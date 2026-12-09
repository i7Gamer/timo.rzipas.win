import type { Locale } from '../../i18n';
import {
  CLIENT_TIMEOUT,
  MAX_CLAIMS,
  PET_SOURCE_PATH,
  exceedsQuestionLimit,
  documentAnswer,
  facts,
  extendedPitchLead,
  hasExtendedPitchClaims,
  catalogDownload,
  isPortfolioPageHref,
  isReviewedSourceHref,
  missingDetails,
  normalize,
  validateResult,
  type AskResult,
} from './catalog';
import {
  clarification,
  followUp,
  languageQuestion,
  moreQuestion,
  pickSubject,
  questionLocale,
  removeChatPrefix,
  socialReply,
  subjectCorrection,
  unknownReply,
} from './conversation';
import {
  findSiteContent,
  namesSiteSubject,
  parseSiteContent,
  petSubject,
  resolveSiteNames,
  type SiteAnswer,
  type SiteSubject,
} from './site-content';
import {
  acknowledgement,
  presentedClaimIds,
  selectChatHistory,
  subjectChange,
  type ChatTurn,
} from './history';
import { LOCAL_PETS_PATH, parseLocalPets, type LocalPets } from './local-pets';
import {
  approvedAnswer,
  isShortPetFollowUp,
  profileFollowUp,
  topicMoreIds,
  type AnswerChoice,
} from './reviewed-questions';
import { TOPIC_PROMPTS } from './topics';
import { CV_DOWNLOADS } from '../../data/cv';
import { planQuestion } from './clause-plan';
import { focusFactIds } from './turn-subject';
import { planTurn } from './turn-plan';
import {
  careerAnchorIndex,
  careerFollowUpScope,
  isEmployerScope,
} from './career';
import {
  projectChoice,
  projectFollowUp,
  PROJECTS_PATH,
} from './project-context';

const SITE_CONTENT_TIMEOUT = 1_500;
const SCROLL_TOLERANCE = 40;
const spotifyPrompts = {
  en: ['What languages does it use?', 'How does it avoid duplicate plays?'],
  de: ['Welche Sprachen nutzt es?', 'Wie vermeidet es doppelte Wiedergaben?'],
};

function addParagraph(parent: HTMLElement, text: string, className?: string) {
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  if (className) paragraph.className = className;
  parent.append(paragraph);
  return paragraph;
}

/** The language of a CV file path, or undefined for any other download. */
const cvFileLocale = (file: string) =>
  (Object.keys(CV_DOWNLOADS) as Locale[]).find(
    (code) => CV_DOWNLOADS[code] === file,
  );

const downloadLabel: Record<Locale, string> = {
  en: 'Download PDF',
  de: 'PDF herunterladen',
};

/** The language of a CV, named in the language of the turn. */
const cvLanguageName: Record<Locale, Record<Locale, string>> = {
  en: { en: 'English', de: 'German' },
  de: { en: 'Englisch', de: 'Deutsch' },
};
const cvLead: Record<Locale, string> = {
  en: 'Here is the CV:',
  de: 'Hier ist der Lebenslauf:',
};

/** A reply-language preference was taken: answered locally, in that language. */
const languageSwitched: Record<Locale, string> = {
  en: 'Okay, I’ll answer in English from now on.',
  de: 'Alles klar, ich antworte ab jetzt auf Deutsch.',
};

/** The CV exists in English and German only; both files are still offered. */
const cvUnavailable: Record<Locale, string> = {
  en: 'The CV exists in English and German only.',
  de: 'Den Lebenslauf gibt es nur auf Englisch und Deutsch.',
};
/** "What languages is the CV in?": the files' languages, not the skills. */
const cvPublished: Record<Locale, string> = {
  en: 'The CV is published in English and German.',
  de: 'Den Lebenslauf gibt es auf Englisch und Deutsch.',
};

function citation(href: string, label: string) {
  if (!isPortfolioPageHref(href) && !isReviewedSourceHref(href)) {
    const attribution = document.createElement('span');
    attribution.className = 'text-muted mt-1 block text-xs';
    attribution.textContent = label;
    attribution.setAttribute('data-ask-attribution', '');
    return attribution;
  }
  const link = document.createElement('a');
  link.className = 'link-accent mt-1 block w-fit text-xs';
  link.href = href;
  if (/^https?:/.test(href)) link.rel = 'noopener noreferrer';
  link.textContent = label;
  link.setAttribute('data-ask-citation', '');
  return link;
}

type Citation = { href: string; label: string };

/** The cited sources of a reply, as shown; attributions keep no link. */
function citationsOf(reply: HTMLElement): Citation[] {
  return Array.from(
    reply.querySelectorAll('[data-ask-citation], [data-ask-attribution]'),
    (element) => ({
      href: element.getAttribute('href') ?? '',
      label: element.textContent ?? '',
    }),
  );
}

/** What one cited source shows: its own paragraphs and its excerpts. */
type SourceGroup = Citation & { paragraphs: string[]; passages: string[] };

const textsOf = (parts: Iterable<Element>) =>
  Array.from(parts, (part) => part.textContent ?? '');

/** The sources of a reply, kept per source so a recall can regroup them. */
function sourcesOf(reply: HTMLElement): SourceGroup[] {
  return Array.from(reply.querySelectorAll('div.space-y-1'), (section) => {
    const source = section.querySelector(
      ':scope > [data-ask-citation], :scope > [data-ask-attribution]',
    );
    return {
      href: source?.getAttribute('href') ?? '',
      label: source?.textContent ?? '',
      paragraphs: textsOf(section.querySelectorAll(':scope > p')),
      passages: textsOf(
        section.querySelectorAll(':scope > [data-ask-evidence] p'),
      ),
    };
  });
}

/** Runs of any whitespace, newlines included. */
const WHITESPACE_RUN = /\s+/g;

/** The answer text shown around the source sections, one entry per block. */
type Frame = { before: string[]; after: string[] };

/** Splits the reply's own blocks around its source sections; none: no sections. */
export function frameOf(reply: HTMLElement): Frame | undefined {
  const nodes = Array.from(reply.childNodes);
  const isSection = (node: Node) =>
    node.nodeType === node.ELEMENT_NODE &&
    (node as Element).matches('div.space-y-1');
  const first = nodes.findIndex(isSection);
  if (first < 0) return undefined;
  const last = nodes.findLastIndex(isSection);
  const blocks = (part: Node[]) =>
    part
      .map((node) => answerText(node).replace(WHITESPACE_RUN, ' ').trim())
      .filter(Boolean);
  return {
    before: blocks(nodes.slice(0, first)),
    after: blocks(nodes.slice(last + 1)),
  };
}

/** The container of one cited source in an answer. */
function sourceSection() {
  const section = document.createElement('div');
  section.className = 'space-y-1';
  return section;
}

function answerText(node: Node): string {
  if (
    node.nodeName === 'A' ||
    node.nodeName === 'DETAILS' ||
    (node.nodeType === node.ELEMENT_NODE &&
      (node as Element).hasAttribute('data-ask-attribution'))
  )
    return '';
  if (node.nodeType === node.TEXT_NODE) return node.textContent ?? '';
  return Array.from(node.childNodes, answerText).filter(Boolean).join(' ');
}

export function setupAskWork(panel: HTMLElement) {
  const siteLocale = document.documentElement.lang;
  const form = panel.querySelector('form');
  const input = panel.querySelector('textarea');
  const button = form?.querySelector('button');
  const reset = panel.querySelector<HTMLButtonElement>('[data-ask-reset]');
  const output = panel.querySelector<HTMLElement>('[data-ask-result]');
  const validation = panel.querySelector<HTMLElement>('[data-ask-validation]');
  const topic = panel.querySelector<HTMLElement>('[data-ask-topic]');
  const controls = panel.querySelector<HTMLElement>('[data-ask-controls]');
  const starters = panel.querySelector<HTMLElement>('[data-ask-starters]');
  const actions = panel.querySelector<HTMLElement>('[data-ask-actions]');
  const staticExamples = panel.querySelector<HTMLElement>(
    '[data-ask-static-examples]',
  );
  const version = panel.dataset.version;
  if (
    !form ||
    !input ||
    !button ||
    !output ||
    !version ||
    (siteLocale !== 'en' && siteLocale !== 'de') ||
    !panel.dataset.messages
  )
    return;

  const siteMessages = JSON.parse(panel.dataset.messages);
  const otherMessages = panel.dataset.askOtherMessages
    ? JSON.parse(panel.dataset.askOtherMessages)
    : siteMessages;
  let locale: 'en' | 'de' = siteLocale;
  let messages = siteMessages;
  const transcript: (ChatTurn & {
    subjects: SiteSubject[];
    evidence: SourceGroup[];
    frame?: Frame;
    /** Sources the answer cited, shown again when it is recalled. */
    citations: Citation[];
    localOnly: boolean;
    /** CV files the turn offered, by the file's language; never sent to a model. */
    documents: Locale[];
    /** Languages the question and answer were written in. */
    questionLang: string;
    answerLang: string;
  })[] = [];
  const replySubjects = new WeakMap<HTMLElement, SiteSubject[]>();
  const replyDocuments = new WeakMap<HTMLElement, Locale[]>();
  /** The catalogue facts a reply presented; the subject a follow-up carries. */
  const replyClaims = new WeakMap<HTMLElement, string[]>();
  const mixedDocuments = new WeakMap<
    HTMLElement,
    { files: Locale[]; labelLocale: Locale; unavailable?: true }
  >();
  /** The language the visitor asked the replies to be in, until they change it. */
  let replyPreference: Locale | undefined;
  /** The language each turn's question text is written in, by its reply. */
  const replyInputLocale = new WeakMap<HTMLElement, Locale>();
  let subjects: SiteSubject[] = [];
  let pending:
    { question: string; subjects: SiteSubject[]; spelling?: true } | undefined;
  let active: AbortController | undefined;
  let pendingChoices: readonly AnswerChoice[] | undefined;
  /** The option a visitor clicked, answered by id rather than by its text. */
  let clickedChoice: AnswerChoice | undefined;
  let suggestTopics = false;
  let unknownCount = 0;
  let followLatest = true;
  let previousScrollTop = 0;
  let localPets: Promise<LocalPets | null> | undefined;
  form.hidden = false;
  const disclosure = panel as HTMLDetailsElement;
  const windowTools = panel.parentElement?.querySelector<HTMLElement>(
    '[data-ask-window-tools]',
  );
  const collapse = windowTools?.querySelector<HTMLButtonElement>(
    '[data-ask-collapse]',
  );
  const restore =
    windowTools?.querySelector<HTMLButtonElement>('[data-ask-restore]');
  if (windowTools) {
    panel.dataset.windowControls = '';
    windowTools.hidden = false;
  }
  const updateWindowControls = () => {
    const open = String(disclosure.open);
    collapse?.setAttribute('aria-expanded', open);
    restore?.setAttribute('aria-expanded', open);
  };
  const setOpen = (open: boolean) => {
    disclosure.open = open;
    updateWindowControls();
  };
  updateWindowControls();
  disclosure.addEventListener('toggle', updateWindowControls);
  collapse?.addEventListener('click', () => setOpen(false));
  restore?.addEventListener('click', () => setOpen(true));
  const submitPrompt = (question: string) => {
    if (button.disabled) return;
    setOpen(true);
    input.value = question;
    input.focus();
    form.requestSubmit();
  };
  // An example the visitor has opened or focused stays until they act.
  let staticExamplesPending =
    !!staticExamples &&
    (!!staticExamples.querySelector('details[open]') ||
      staticExamples.contains(document.activeElement));
  const showStarters = () => {
    if (!starters) return;
    staticExamplesPending = false;
    starters.hidden = transcript.some(({ subjects }) => subjects.length > 0);
    if (staticExamples) staticExamples.hidden = true;
  };
  if (starters) {
    if (!staticExamplesPending) showStarters();
    for (const starter of starters.querySelectorAll<HTMLButtonElement>(
      '[data-ask-prompt]',
    )) {
      const question = starter.dataset.askPrompt;
      if (question)
        starter.addEventListener('click', () => submitPrompt(question));
    }
  }
  output.addEventListener('scroll', () => {
    const { scrollHeight, clientHeight, scrollTop } = output;
    if (scrollHeight - clientHeight - scrollTop <= SCROLL_TOLERANCE)
      followLatest = true;
    else if (scrollTop < previousScrollTop) followLatest = false;
    previousScrollTop = scrollTop;
  });
  const scrollToLatest = () => {
    if (followLatest) {
      output.scrollTop = output.scrollHeight;
      previousScrollTop = output.scrollTop;
    }
  };
  const observedReplies = new Set<HTMLElement>();
  const outputObserver =
    typeof ResizeObserver === 'undefined'
      ? undefined
      : new ResizeObserver(scrollToLatest);
  outputObserver?.observe(output);

  const sayUnknown = (reply: HTMLElement) => {
    reply.textContent = unknownReply(locale, unknownCount++);
    suggestTopics = true;
  };
  /** The question to offer again after the content index was unavailable. */
  let retryLine: string | undefined;
  /**
   * A temporary failure (limit, timeout, network) with nothing to show: keep
   * the typed question in the input and offer Retry to ask it again.
   */
  const offerRetry = (reply: HTMLElement, text: string, line: string) => {
    reply.textContent = text;
    retryLine = line;
    if (!input.value) input.value = line;
  };
  // A missing index is an outage, not an absent fact: it never says "not found".
  const sayMissing = (
    reply: HTMLElement,
    indexAvailable: boolean,
    line: string,
  ) => {
    if (indexAvailable) return sayUnknown(reply);
    offerRetry(reply, messages.offline, line);
  };
  const indexOnly = panel.dataset.mode === 'index';
  const canShowSiteImmediately = (answer: SiteAnswer) =>
    indexOnly ||
    (!answer.preferModel &&
      (answer.status !== 'unknown' ||
        answer.localOnly ||
        Boolean(answer.choices)));
  const askProjectScope = (
    reply: HTMLElement,
    project: NonNullable<ReturnType<typeof projectChoice>>,
    question: string,
  ) => {
    pending = {
      question,
      subjects: [
        project,
        {
          href: PROJECTS_PATH,
          label: locale === 'de' ? 'Andere Projekte' : 'Other projects',
        },
      ],
    };
    rememberSubjects(reply, pending.subjects);
    reply.textContent =
      locale === 'de'
        ? `Möchtest du mehr über ${project.label} erfahren oder über andere Projekte?`
        : `Do you mean more about ${project.label}, or other projects?`;
  };
  const setSubjects = (nextSubjects: SiteSubject[]) => {
    subjects = nextSubjects;
    if (topic) {
      topic.lang = locale;
      topic.hidden = subjects.length !== 1;
      topic.textContent = topic.hidden
        ? ''
        : messages.topic.replace('{subject}', () => subjects[0].label);
    }
  };
  const rememberSubjects = (
    reply: HTMLElement,
    nextSubjects: SiteSubject[],
  ) => {
    setSubjects(nextSubjects);
    replySubjects.set(reply, nextSubjects);
  };
  const updateActions = () => {
    if (!actions) return;
    const options = pending ? undefined : pendingChoices;
    const choices =
      pending?.subjects.map(({ label }) => label) ??
      options?.map(({ label }) => label);
    const suggestions =
      subjects.length === 1 &&
      subjects[0].href === '/projects/spotify-stats-tracker/'
        ? spotifyPrompts[locale].filter(
            (prompt) =>
              !transcript.some(
                ({ question }) => normalize(question) === normalize(prompt),
              ),
          )
        : [];
    const topics =
      !suggestions.length && suggestTopics ? TOPIC_PROMPTS[locale] : [];
    const retryButtons: HTMLButtonElement[] = [];
    if (retryLine) {
      const again = retryLine;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn-muted text-sm';
      retry.lang = locale;
      retry.setAttribute('data-ask-retry', '');
      retry.textContent = messages.retry;
      retry.addEventListener('click', () => submitPrompt(again));
      retryButtons.push(retry);
    }
    actions.replaceChildren(
      ...retryButtons,
      ...(choices ?? (suggestions.length ? suggestions : topics)).map(
        (label) => {
          const action = document.createElement('button');
          action.type = 'button';
          action.className = 'btn-muted text-sm';
          action.lang = locale;
          action.textContent = label;
          action.addEventListener('click', () => {
            clickedChoice = options?.find((option) => option.label === label);
            submitPrompt(label);
          });
          return action;
        },
      ),
    );
  };
  const rememberReply = (question: string, reply: HTMLElement) => {
    // A mixed turn answers its fact clauses first and always adds its files.
    const mixed = mixedDocuments.get(reply);
    if (mixed) {
      mixedDocuments.delete(reply);
      showDocuments(reply, mixed.files, mixed.labelLocale);
      if (mixed.unavailable)
        addParagraph(reply, cvUnavailable[mixed.labelLocale]);
    }
    const answer = answerText(reply)
      .replace(/[\s\p{Cc}]+/gu, ' ')
      .toWellFormed()
      .trim();
    if (answer)
      transcript.push({
        question: question.replace(/[\p{Cc}]/gu, ' ').toWellFormed(),
        answer,
        ...(replyClaims.get(reply)?.length
          ? { claimIds: replyClaims.get(reply) }
          : {}),
        subjects: replySubjects.get(reply) ?? [],
        evidence: sourcesOf(reply),
        frame: frameOf(reply),
        citations: citationsOf(reply),
        localOnly: reply.hasAttribute('data-ask-local-only'),
        documents: replyDocuments.get(reply) ?? [],
        questionLang: replyInputLocale.get(reply) ?? locale,
        answerLang: reply.lang || locale,
      });
    if (starters)
      starters.hidden = transcript.some(({ subjects }) => subjects.length > 0);
    updateActions();
    scrollToLatest();
  };

  const showFacts = (
    reply: HTMLElement,
    result: AskResult,
    pageAnswer?: SiteAnswer | null,
  ) => {
    if (result.status === 'unknown') {
      sayUnknown(reply);
      return;
    }
    replyClaims.set(reply, presentedClaimIds(result.claims));
    reply.textContent =
      result.status === 'partial' && !result.missing ? messages.partial : '';
    if (hasExtendedPitchClaims(result.claims))
      addParagraph(reply, extendedPitchLead[result.locale]);
    const sources = new Map(
      result.sources.map((source) => [source.id, source]),
    );
    const lastClaimBySource = new Map(
      result.claims.map(({ sourceId }, index) => [sourceId, index]),
    );
    const citedSources = new Set<string>();
    result.claims.forEach(({ sourceId, text }, index) => {
      addParagraph(reply, text);
      const source = sources.get(sourceId);
      if (
        source &&
        lastClaimBySource.get(sourceId) === index &&
        !citedSources.has(sourceId)
      ) {
        reply.append(citation(source.href, source.label));
        citedSources.add(sourceId);
      }
    });
    for (const source of result.sources) {
      if (!citedSources.has(source.id)) {
        reply.append(citation(source.href, source.label));
        citedSources.add(source.id);
      }
    }
    if (result.missing)
      addParagraph(
        reply,
        missingDetails[result.missing][result.locale],
        'text-muted',
      );
    const confirmed = new Map<string, SiteSubject>();
    for (const { href, label } of result.sources) {
      const [path, fragment] = href.split('#');
      const resolved = pageAnswer?.subjects?.filter(
        (subject) =>
          subject.href === path &&
          (path !== '/about/' ||
            !fragment ||
            (subject.heading &&
              normalize(subject.heading).includes(normalize(fragment)))),
      );
      if (path === PET_SOURCE_PATH) {
        confirmed.set(
          path,
          petSubject(
            result.locale,
            result.claims.map(({ id }) => id),
          ),
        );
      } else if (resolved?.length) {
        for (const subject of resolved)
          confirmed.set(subject.href + '#' + (subject.heading ?? ''), subject);
      } else if (path.startsWith('/projects/') && path !== '/projects/') {
        // The project overview and contribution may cite the same subject.
        confirmed.set(path + '#', { href: path, label: label.split(' · ')[0] });
      } else if (isPortfolioPageHref(href) && isReviewedSourceHref(href)) {
        // Other portfolio sources (“/about/#tutoring”) keep their canonical
        // link, so a follow-up reaches the gateway with this subject.
        confirmed.set(href, { href, label: label.split(' · ').at(-1)! });
      }
    }
    rememberSubjects(reply, [...confirmed.values()]);
  };

  /** The collapsed supporting excerpts of an answer, still empty. */
  const evidenceBlock = (label: string) => {
    const evidence = document.createElement('details');
    evidence.setAttribute('data-ask-evidence', '');
    evidence.className = 'text-muted text-xs';
    const summary = document.createElement('summary');
    summary.textContent = label;
    summary.className = 'cursor-pointer';
    evidence.append(summary);
    return evidence;
  };
  const showSite = (
    reply: HTMLElement,
    answer: SiteAnswer,
    subject?: SiteSubject,
    related = false,
  ) => {
    const { status, sources, missing, lead, note } = answer;
    if (answer.localOnly) reply.setAttribute('data-ask-local-only', '');
    if (answer.choices) pendingChoices = answer.choices;
    replyClaims.set(
      reply,
      presentedClaimIds((answer.claimIds ?? []).map((id) => ({ id }))),
    );
    reply.replaceChildren();
    if (lead) addParagraph(reply, lead);
    const statusLine =
      note ??
      (status === 'unknown'
        ? subject && messages.missingSubject
          ? messages.missingSubject.replace('{subject}', () => subject.label)
          : messages.seePage
        : status === 'partial' && !missing.length
          ? messages.partial
          : related && !lead && !answer.preferModel
            ? messages.related
            : '');
    if (statusLine)
      addParagraph(
        reply,
        statusLine,
        related || lead ? 'text-muted' : undefined,
      );
    for (const { href, title, excerpts } of sources) {
      const section = sourceSection();
      const supporting = excerpts.filter((text) => text !== lead);
      const evidence =
        lead && supporting.length ? evidenceBlock(messages.evidence) : null;
      for (const text of supporting) {
        const spec =
          (subject ?? answer.subjects?.[0])?.heading &&
          answer.subjects?.length === 1 &&
          /^(CPU|GPU|RAM|Memory|OS) (.+)$/.exec(text);
        const label = subject?.label ?? answer.subjects?.[0]?.label;
        const sentence =
          spec && label && messages.spec
            ? messages.spec.replace(
                /\{(subject|spec|value)\}/g,
                (_: string, key: string) =>
                  ({ subject: label, spec: spec[1], value: spec[2] })[
                    key as 'subject' | 'spec' | 'value'
                  ],
              )
            : text;
        addParagraph(evidence ?? section, sentence);
      }
      section.append(citation(href, title));
      if (evidence) section.append(evidence);
      reply.append(section);
    }
    for (const detail of missing) {
      addParagraph(
        reply,
        messages.missing.replace('{detail}', () => detail),
        'text-muted',
      );
    }
    const offered: Locale[] = [];
    for (const file of answer.downloads ?? []) {
      if (!catalogDownload(file)) continue;
      const link = document.createElement('a');
      link.className = 'link-accent mt-2 block w-fit text-sm';
      link.href = file;
      link.setAttribute('download', '');
      link.textContent = downloadLabel[locale];
      reply.append(link);
      // A CV file is the same typed action as in a presented turn: recorded
      // so a recall or language switch replays it.
      const cvLocale = cvFileLocale(file);
      if (cvLocale && !offered.includes(cvLocale)) offered.push(cvLocale);
    }
    if (offered.length) replyDocuments.set(reply, offered);
    if (answer.subjects?.length) rememberSubjects(reply, answer.subjects);
  };

  /** The CV links of a presented turn, resolved only through CV_DOWNLOADS. */
  const showDocuments = (
    reply: HTMLElement,
    documents: readonly Locale[],
    labelLocale: Locale,
  ) => {
    for (const file of documents) {
      const link = document.createElement('a');
      link.className = 'link-accent mt-2 block w-fit text-sm';
      link.href = CV_DOWNLOADS[file];
      link.setAttribute('download', '');
      link.textContent = `${downloadLabel[labelLocale]} (${cvLanguageName[labelLocale][file]})`;
      reply.append(link);
    }
    replyDocuments.set(reply, [...documents]);
  };

  type PresentedTurn = (typeof transcript)[number];
  /** A turn's subjects and local-only status, restored on a replayed reply. */
  const replayMetadata = (reply: HTMLElement, turn: PresentedTurn) => {
    if (turn.subjects.length) rememberSubjects(reply, turn.subjects);
    if (turn.localOnly) reply.setAttribute('data-ask-local-only', '');
  };
  /** Presents an earlier answer again: text language, sources, files, facts. */
  const replayPresented = (reply: HTMLElement, turn: PresentedTurn) => {
    const label = (
      turn.answerLang === siteLocale ? siteMessages : otherMessages
    ).evidence;
    const groups = [...turn.evidence];
    // Grouped paragraphs are in the flat answer text too: a replay that lays
    // the sections out again starts from the text around them instead.
    const { frame } = turn;
    const regroup = frame && groups.some(({ paragraphs }) => paragraphs.length);
    if (frame && regroup) {
      reply.replaceChildren();
      for (const text of frame.before) addParagraph(reply, text);
    }
    for (const cited of turn.citations) {
      const at = groups.findIndex(
        ({ href, label: title }) =>
          href === cited.href && title === cited.label,
      );
      if (at < 0) {
        reply.append(citation(cited.href, cited.label));
        continue;
      }
      const [{ paragraphs, passages }] = groups.splice(at, 1);
      const section = sourceSection();
      for (const text of paragraphs) addParagraph(section, text);
      section.append(citation(cited.href, cited.label));
      if (passages.length) {
        const evidence = evidenceBlock(label);
        for (const text of passages) addParagraph(evidence, text);
        section.append(evidence);
      }
      reply.append(section);
    }
    if (frame && regroup)
      for (const text of frame.after) addParagraph(reply, text);
    reply.lang = turn.answerLang;
    showDocuments(
      reply,
      turn.documents,
      turn.answerLang === 'de' ? 'de' : 'en',
    );
    if (turn.documents.length) setSubjects([]);
    if (turn.claimIds) replyClaims.set(reply, turn.claimIds);
    replayMetadata(reply, turn);
  };
  const describedBy = input.getAttribute('aria-describedby') ?? '';
  const markInvalid = () => {
    if (!validation) return;
    input.setAttribute('aria-invalid', 'true');
    if (validation.id && !describedBy.split(' ').includes(validation.id))
      input.setAttribute(
        'aria-describedby',
        `${describedBy} ${validation.id}`.trim(),
      );
  };
  const clearInvalid = () => {
    if (validation) validation.textContent = '';
    input.removeAttribute('aria-invalid');
    input.setAttribute('aria-describedby', describedBy);
  };
  input.addEventListener('input', () => {
    if (!input.hasAttribute('aria-invalid')) return;
    const line = input.value.trim();
    // Stays invalid, with its localized error, until the value is valid.
    if (!line || exceedsQuestionLimit(line)) {
      if (validation) validation.textContent = siteMessages.length;
      markInvalid();
    } else clearInvalid();
  });

  input.addEventListener('focus', () => {
    if (staticExamplesPending) showStarters();
  });

  reset?.addEventListener('click', () => {
    active?.abort();
    active = undefined;
    locale = siteLocale;
    // The reply language is a per-conversation choice.
    replyPreference = undefined;
    messages = siteMessages;
    setSubjects([]);
    pending = undefined;
    pendingChoices = undefined;
    suggestTopics = false;
    // The conversation a retry would continue is gone with it.
    retryLine = undefined;
    unknownCount = 0;
    transcript.length = 0;
    for (const reply of observedReplies) outputObserver?.unobserve(reply);
    observedReplies.clear();
    output.replaceChildren();
    if (controls) controls.hidden = true;
    if (staticExamplesPending) showStarters();
    if (starters) starters.hidden = false;
    updateActions();
    followLatest = true;
    clearInvalid();
    input.value = '';
    button.disabled = false;
    input.focus();
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!button.disabled) form.requestSubmit();
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const line = input.value.trim();
    if (!line || exceedsQuestionLimit(line)) {
      if (validation) validation.textContent = siteMessages.length;
      markInvalid();
      return;
    }
    if (staticExamplesPending) showStarters();
    setOpen(true);
    followLatest = true;
    const offeredChoices = pendingChoices;
    suggestTopics = false;
    const plan = planQuestion(
      line,
      locale,
      (transcript.at(-1)?.documents.length ?? 0) > 0,
    );
    // The question's own language, whatever language the replies are in.
    const inputLocale =
      plan.action === 'language'
        ? questionLocale(line, locale)
        : plan.replyLocale;
    locale =
      plan.action === 'language'
        ? plan.replyLocale
        : (replyPreference ?? plan.replyLocale);
    messages = locale === siteLocale ? siteMessages : otherMessages;
    clearInvalid();
    input.value = '';
    if (controls) controls.hidden = false;
    if (starters) starters.hidden = true;
    actions?.replaceChildren();
    retryLine = undefined;
    const speaker = (name: string) => {
      const label = document.createElement('span');
      label.className = 'sr-only';
      label.lang = locale;
      label.textContent = name;
      label.setAttribute('data-ask-speaker', '');
      output.append(label);
    };
    speaker(messages.speakerYou);
    const userMessage = addParagraph(
      output,
      line,
      'bg-panel ml-auto w-fit max-w-[85%] rounded-xl px-3 py-2 whitespace-pre-wrap break-words',
    );
    userMessage.setAttribute('data-ask-user', '');
    userMessage.lang = inputLocale;
    const reply = document.createElement('div');
    reply.className =
      'bg-surface max-w-[95%] space-y-2 rounded-xl border border-line px-3 py-2 break-words';
    reply.setAttribute('data-ask-reply', '');
    reply.lang = locale;
    replyInputLocale.set(reply, inputLocale);
    speaker(messages.speakerAsk);
    output.append(reply);
    outputObserver?.observe(reply);
    observedReplies.add(reply);
    scrollToLatest();

    if (plan.action === 'language') {
      replyPreference = plan.replyLocale;
      reply.textContent = languageSwitched[locale];
      pending = undefined;
      rememberReply(line, reply);
      return;
    }

    const social = socialReply(line, locale);
    if (social) {
      reply.textContent = social;
      // A greeting or thank-you leaves offered choices open for the next turn.
      if (!acknowledgement.test(normalize(line))) pendingChoices = undefined;
      rememberReply(line, reply);
      return;
    }
    pendingChoices = undefined;

    const cvLocales = plan.documents;
    if (cvLocales && plan.factQuestion)
      mixedDocuments.set(reply, {
        files: cvLocales,
        labelLocale: locale,
        ...(plan.unavailable ? { unavailable: true as const } : {}),
      });
    if (cvLocales && !plan.factQuestion) {
      pending = undefined;
      addParagraph(reply, cvLead[locale]);
      setSubjects([]);
      showDocuments(reply, cvLocales, locale);
      if (plan.unavailable) addParagraph(reply, cvUnavailable[locale]);
      else if (plan.languages) addParagraph(reply, cvPublished[locale]);
      rememberReply(line, reply);
      return;
    }

    const spokenQuestion = removeChatPrefix(plan.factQuestion ?? line);
    const planned = planTurn({
      transcript,
      line,
      spokenQuestion,
      offeredChoices,
      clickedChoice,
      pending,
    });
    clickedChoice = undefined;
    pending = undefined;
    if (planned.kind === 'choices') {
      const picked = planned.ids.flatMap((id) =>
        facts.filter((fact) => fact.id === id),
      );
      showFacts(
        reply,
        documentAnswer(picked, 'answer', 'index', locale, version),
      );
      rememberReply(line, reply);
      return;
    }
    if (planned.kind === 'recall') {
      const { recalled } = planned;
      reply.textContent =
        recalled.turn?.[recalled.field] ??
        (locale === 'de'
          ? 'Das finde ich in diesem Chat nicht.'
          : 'I can’t find that in this chat.');
      if (recalled.turn && recalled.field === 'answer')
        replayPresented(reply, recalled.turn);
      else if (recalled.turn) reply.lang = recalled.turn.questionLang;
      if (recalled.turn && recalled.field === 'question')
        replayMetadata(reply, recalled.turn);
      rememberReply(line, reply);
      return;
    }
    if (planned.kind === 'earlier') {
      const earlier = planned.turn;
      reply.textContent = earlier.answer;
      replayPresented(reply, earlier);
      rememberReply(line, reply);
      return;
    }
    if (planned.kind === 'example') {
      showFacts(
        reply,
        documentAnswer([planned.example], 'answer', 'index', locale, version),
      );
      rememberReply(line, reply);
      return;
    }
    const { rawQuestion, choseSpelling, vagueDetail, pivot, earlier } = planned;
    const projectListChosen = planned.projectListChosen;
    let chosen = planned.chosen;
    let question = planned.question;

    const controller = new AbortController();
    active = controller;
    if (document.activeElement === button) input.focus();
    button.disabled = true;
    reply.textContent = messages.wait;
    let pageAnswer: SiteAnswer | null = null;
    let focus: SiteSubject | undefined;
    let projectForClarification: ReturnType<typeof projectChoice>;
    let focusIds: string[] = [];
    try {
      // Fetch the content for this build and language. Conversation state stays in this tab.
      const contentPath = '/ask-content-' + locale + '.json';
      const index = await fetch(contentPath, {
        cache: 'no-cache',
        redirect: 'error',
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(SITE_CONTENT_TIMEOUT),
        ]),
      })
        .then(async (response) =>
          response.ok ? parseSiteContent(await response.json(), locale) : null,
        )
        .catch(() => null);
      if (index && panel.dataset.askLocalPets === 'true') {
        localPets ??= fetch(LOCAL_PETS_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.timeout(SITE_CONTENT_TIMEOUT),
        })
          .then(async (response) =>
            response.ok ? parseLocalPets(await response.json()) : null,
          )
          .catch(() => null);
        const pets = await localPets;
        if (pets) index.localPets = pets;
        else localPets = undefined;
      }
      controller.signal.throwIfAborted();

      if (index) {
        const resolved = resolveSiteNames(
          question,
          index,
          choseSpelling ? chosen?.label : undefined,
        );
        if (resolved.alternatives.length) {
          setSubjects([]);
          const candidates = index.pages.filter(({ title }) =>
            resolved.alternatives.includes(title),
          );
          pending = {
            question: resolved.question,
            subjects: candidates.map(({ href, title }) => ({
              href,
              label: title,
            })),
            spelling: true,
          };
          reply.textContent = clarification(locale, resolved.alternatives);
          return;
        }
        question = resolved.question;
      }

      const correction = !chosen && subjectCorrection(rawQuestion);
      if (index && correction) {
        const target = pickSubject(
          correction,
          index.pages.map(({ href, title }) => ({ href, label: title })),
        );
        if (target) {
          const last = transcript.at(-1);
          const priorQuestion = last && followUp(last.question);
          if (priorQuestion) chosen = target;
          question = priorQuestion || correction;
        }
      }

      const publicHistory = transcript.filter(({ localOnly }) => !localOnly);
      const terms = normalize(question);
      const profileQuestion = profileFollowUp(terms, publicHistory);
      if (terms !== profileQuestion) question = profileQuestion;
      const topicMore = topicMoreIds(normalize(question), publicHistory);
      const careerFollowUp = topicMore
        ? undefined
        : careerFollowUpScope(normalize(question), publicHistory);
      const projectContext =
        !careerFollowUp &&
        (!chosen || projectListChosen) &&
        projectFollowUp(normalize(question), publicHistory);
      if (projectContext) projectForClarification = projectContext.focus;
      const petFollowUp =
        subjects.length === 1 &&
        subjects[0].href === PET_SOURCE_PATH &&
        isShortPetFollowUp(normalize(question));
      const next = followUp(question) ?? (petFollowUp ? question : null);
      const shortFollowUp = next && normalize(next);
      const isFollowUp =
        chosen ||
        earlier ||
        petFollowUp ||
        (shortFollowUp &&
          !subjectChange.test(shortFollowUp) &&
          !approvedAnswer(profileQuestion, question) &&
          !topicMore &&
          (languageQuestion.test(shortFollowUp) ||
            moreQuestion.test(shortFollowUp) ||
            !(index && namesSiteSubject(question, index))));
      if (projectContext && !projectContext.projectId) {
        if ('preserveSubjects' in projectContext) {
          const visibleSubjects =
            transcript.findLast(
              ({ question, subjects: prior }) =>
                !acknowledgement.test(normalize(question)) &&
                prior.some(({ href }) => href.startsWith(PROJECTS_PATH)),
            )?.subjects ?? subjects;
          if (visibleSubjects.length) {
            pending = {
              question: next ?? question,
              subjects: visibleSubjects,
            };
            rememberSubjects(reply, visibleSubjects);
            reply.textContent =
              (locale === 'de'
                ? 'Über welches Projekt möchtest du mehr erfahren? '
                : 'Which project would you like to hear more about? ') +
              visibleSubjects.map(({ label }) => label).join(', ');
            return;
          }
        } else {
          setSubjects([]);
        }
        if (projectContext.listRequested && index)
          pageAnswer = findSiteContent(
            question,
            index,
            'overview',
            undefined,
            publicHistory,
          );
      } else if (!careerFollowUp && isFollowUp) {
        const previous =
          pivot && earlier && pickSubject(pivot[1], earlier.subjects);
        const options = chosen
          ? [chosen]
          : previous
            ? [previous]
            : earlier
              ? earlier.subjects
              : subjects;
        if (options.length !== 1) {
          if (options.length) {
            pending = { question: next ?? question, subjects: options };
            rememberSubjects(reply, options);
          }
          reply.textContent = clarification(
            locale,
            options.map(({ label }) => label),
          );
          return;
        }
        focus = options[0];
        if (
          focus.href === '/homelab/' &&
          shortFollowUp &&
          (languageQuestion.test(shortFollowUp) ||
            /duplicate plays|doppelte wiedergaben/.test(shortFollowUp))
        ) {
          const projects = new Map<string, SiteSubject>();
          for (const { subjects: prior } of transcript)
            for (const subject of prior)
              if (
                subject.href.startsWith('/projects/') &&
                subject.href !== '/projects/'
              )
                projects.set(subject.href, subject);
          const choices = [...projects.values()].slice(-MAX_CLAIMS);
          if (choices.length)
            pending = { question: next ?? question, subjects: choices };
          reply.textContent =
            choices.length > 1
              ? clarification(
                  locale,
                  choices.map(({ label }) => label),
                )
              : locale === 'de'
                ? 'Welches Projekt meinst du?'
                : 'Which project do you mean?';
          return;
        }
        pageAnswer =
          index && !vagueDetail
            ? ((choseSpelling
                ? findSiteContent(
                    question,
                    index,
                    'overview',
                    focus,
                    publicHistory,
                  )
                : null) ??
              findSiteContent(
                next ?? question,
                index,
                'related',
                focus,
                publicHistory,
              ))
            : null;
        if ((pageAnswer && canShowSiteImmediately(pageAnswer)) || indexOnly) {
          if (pageAnswer) showSite(reply, pageAnswer, focus);
          else sayMissing(reply, Boolean(index), line);
          return;
        }
        // The chosen subject travels as its facts, not as text in the question.
        focusIds = focusFactIds(focus.href);
        question = next ?? question;
      } else {
        setSubjects([]);

        const overview =
          index &&
          findSiteContent(
            question,
            index,
            'overview',
            undefined,
            publicHistory,
          );
        if (overview && canShowSiteImmediately(overview)) {
          showSite(reply, overview);
          return;
        }
        pageAnswer =
          overview ??
          (index && !vagueDetail ? findSiteContent(question, index) : null);
      }
      const excerptCount = pageAnswer?.sources.reduce(
        (count, { excerpts }) => count + excerpts.length,
        0,
      );
      if (
        pageAnswer &&
        !pageAnswer.preferModel &&
        (pageAnswer.status === 'partial' || (excerptCount ?? 0) > 1)
      ) {
        showSite(reply, pageAnswer);
        return;
      }
      if (indexOnly) {
        if (pageAnswer) showSite(reply, pageAnswer, undefined, true);
        else sayMissing(reply, Boolean(index), line);
        return;
      }
      const history = selectChatHistory(
        publicHistory.map(({ question, answer, claimIds }) => ({
          question,
          answer,
          ...(claimIds ? { claimIds } : {}),
        })),
        question,
        isEmployerScope(careerFollowUp)
          ? careerAnchorIndex(publicHistory)
          : undefined,
      );
      const response = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        body: JSON.stringify({
          question,
          locale,
          ...(history.length ? { history } : {}),
          ...(focusIds.length ? { focusIds } : {}),
        }),
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(CLIENT_TIMEOUT),
        ]),
      });
      controller.signal.throwIfAborted();
      if (response.status === 429) {
        if (projectForClarification) {
          askProjectScope(reply, projectForClarification, question);
        } else if (pageAnswer) {
          showSite(reply, pageAnswer, focus, true);
          addParagraph(reply, messages.limited, 'text-muted');
        } else {
          offerRetry(reply, messages.limited, line);
        }
        return;
      }
      if (!response.ok) throw new Error('Ask unavailable');
      const result = validateResult(await response.json(), locale, version);
      controller.signal.throwIfAborted();
      if (!result) throw new Error('Invalid answer');
      const project =
        result.clarifyProject && projectChoice(result.clarifyProject);
      if (project) {
        askProjectScope(reply, project, question);
        return;
      }
      if (result.status === 'unknown' && pageAnswer)
        showSite(reply, pageAnswer, focus, true);
      else showFacts(reply, result, pageAnswer);
    } catch {
      if (controller.signal.aborted) return;
      if (projectForClarification)
        askProjectScope(reply, projectForClarification, question);
      else if (pageAnswer) showSite(reply, pageAnswer, focus, true);
      else {
        offerRetry(reply, messages.offline, line);
        suggestTopics = true;
      }
    } finally {
      if (active === controller) {
        rememberReply(line, reply);
        active = undefined;
        button.disabled = false;
      }
    }
  });
}
