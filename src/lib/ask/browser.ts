import { CV_DOWNLOADS } from '../../data/cv';
import type { Locale } from '../../i18n';
import {
  CLIENT_TIMEOUT,
  exceedsQuestionLimit,
  MAX_HISTORY_TURNS,
  sourceLink,
  withCitations,
  topicFor,
  topics,
  validateResult,
  type ChatTurn,
} from './catalog';
import {
  cvFileLabel,
  cvLead,
  cvRequest,
  languageReply,
  questionLocale,
  replyLanguage,
  socialReply,
  unknownReply,
} from './chat';

/** Closer to the end than this counts as reading along. */
const SCROLL_TOLERANCE = 40;
const TOO_MANY_REQUESTS = 429;

/** The panel's own texts, rendered into it for both languages. */
type Messages = Record<
  | 'wait'
  | 'offline'
  | 'limited'
  | 'retry'
  | 'partial'
  | 'related'
  | 'length'
  | 'speakerYou'
  | 'speakerAsk',
  string
>;

/** The gateway had no answer to give; `limited` when it was asked too often. */
class Unavailable extends Error {
  readonly limited: boolean;
  constructor(limited: boolean) {
    super('Ask unavailable');
    this.limited = limited;
  }
}

function addParagraph(parent: HTMLElement, text: string, className?: string) {
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  if (className) paragraph.className = className;
  parent.append(paragraph);
  return paragraph;
}

function addLink(parent: HTMLElement, href: string, label: string) {
  const link = document.createElement('a');
  link.className = 'link-accent mt-1 block w-fit text-xs';
  link.href = href;
  if (/^https?:/.test(href)) link.rel = 'noopener noreferrer';
  link.textContent = label;
  parent.append(link);
  return link;
}

/** The reviewed text of each fact, with every source cited once. */
export function showFacts(
  reply: HTMLElement,
  factIds: readonly string[],
  locale: Locale,
) {
  for (const { answer, sourceIds } of withCitations(factIds)) {
    addParagraph(reply, answer[locale]);
    for (const id of sourceIds) {
      const { href, label } = sourceLink(id, locale);
      addLink(reply, href, label).setAttribute('data-ask-citation', '');
    }
  }
}

function showCvFiles(
  reply: HTMLElement,
  files: readonly Locale[],
  locale: Locale,
) {
  for (const file of files)
    addLink(reply, CV_DOWNLOADS[file], cvFileLabel(locale, file)).setAttribute(
      'download',
      '',
    );
}

async function askGateway(
  question: string,
  locale: Locale,
  history: readonly ChatTurn[],
  version: string,
  signal: AbortSignal,
) {
  const response = await fetch('/api/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    redirect: 'error',
    body: JSON.stringify({
      question,
      locale,
      ...(history.length ? { history } : {}),
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT)]),
  });
  if (!response.ok)
    throw new Unavailable(response.status === TOO_MANY_REQUESTS);
  const result = validateResult(await response.json(), version);
  if (!result) throw new Unavailable(false);
  return result;
}

/** The collapse and restore buttons in the panel's title bar. */
function setUpWindowControls(panel: HTMLDetailsElement) {
  const tools = panel.parentElement?.querySelector<HTMLElement>(
    '[data-ask-window-tools]',
  );
  const collapse = tools?.querySelector('[data-ask-collapse]');
  const restore = tools?.querySelector('[data-ask-restore]');
  if (tools) {
    panel.dataset.windowControls = '';
    tools.hidden = false;
  }
  const update = () => {
    for (const control of [collapse, restore])
      control?.setAttribute('aria-expanded', String(panel.open));
  };
  const setOpen = (open: boolean) => {
    panel.open = open;
    update();
  };
  update();
  panel.addEventListener('toggle', update);
  collapse?.addEventListener('click', () => setOpen(false));
  restore?.addEventListener('click', () => setOpen(true));
  return setOpen;
}

/** Keeps the newest reply in view until the visitor scrolls back up. */
function followLatest(output: HTMLElement) {
  let following = true;
  let previousTop = 0;
  const scroll = () => {
    if (!following) return;
    output.scrollTop = output.scrollHeight;
    previousTop = output.scrollTop;
  };
  output.addEventListener('scroll', () => {
    const { scrollHeight, clientHeight, scrollTop } = output;
    if (scrollHeight - clientHeight - scrollTop <= SCROLL_TOLERANCE)
      following = true;
    else if (scrollTop < previousTop) following = false;
    previousTop = scrollTop;
  });
  // Replies can grow after they were added (fonts, a rotated phone).
  const observer =
    typeof ResizeObserver === 'undefined'
      ? undefined
      : new ResizeObserver(scroll);
  observer?.observe(output);
  return {
    scroll,
    watch: (reply: HTMLElement) => observer?.observe(reply),
    restart() {
      following = true;
    },
    clear() {
      observer?.disconnect();
      observer?.observe(output);
      following = true;
    },
  };
}

export function setupAskWork(panel: HTMLDetailsElement) {
  const siteLocale = document.documentElement.lang;
  const form = panel.querySelector('form');
  const input = panel.querySelector('textarea');
  const button = form?.querySelector<HTMLButtonElement>('[type="submit"]');
  const output = panel.querySelector<HTMLElement>('[data-ask-result]');
  const actions = panel.querySelector<HTMLElement>('[data-ask-actions]');
  const reset = panel.querySelector<HTMLButtonElement>('[data-ask-reset]');
  const validation = panel.querySelector<HTMLElement>('[data-ask-validation]');
  const examples = panel.querySelector<HTMLElement>(
    '[data-ask-static-examples]',
  );
  const { version, messages: texts } = panel.dataset;
  if (
    !form ||
    !input ||
    !button ||
    !output ||
    !actions ||
    !reset ||
    !validation ||
    !version ||
    !texts ||
    (siteLocale !== 'en' && siteLocale !== 'de')
  )
    return;

  const messages: Record<Locale, Messages> = JSON.parse(texts);
  const setOpen = setUpWindowControls(panel);
  const view = followLatest(output);
  /** Answered turns only: small talk and failures explain no follow-up. */
  const history: ChatTurn[] = [];
  let locale: Locale = siteLocale;
  /** Set when the visitor asked for a language, until New chat. */
  let chosenLocale: Locale | undefined;
  let unknownCount = 0;
  let active: AbortController | undefined;

  const submit = (question: string) => {
    if (button.disabled) return;
    input.value = question;
    input.focus();
    form.requestSubmit();
  };
  const actionButton = (label: string, question: string) => {
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'btn-muted text-sm';
    action.lang = locale;
    action.textContent = label;
    action.addEventListener('click', () => submit(question));
    return action;
  };
  /** Topics are answered in the page, so they also work without the gateway. */
  const topicButtons = () => {
    const asked = new Set(history.map(({ question }) => topicFor(question)));
    return topics
      .filter((topic) => !asked.has(topic))
      .map(({ question }) => actionButton(question[locale], question[locale]));
  };

  // The examples are for visitors without script. One that is already open or
  // focused stays until the visitor moves on to the question field.
  const showTopics = () => {
    if (!examples || examples.hidden) return;
    examples.hidden = true;
    if (!history.length) actions.replaceChildren(...topicButtons());
  };
  form.hidden = false;
  if (
    !examples?.querySelector('details[open]') &&
    !examples?.contains(document.activeElement)
  )
    showTopics();
  input.addEventListener('focus', showTopics);

  const describedBy = input.getAttribute('aria-describedby') ?? '';
  const isValid = () => {
    const line = input.value.trim();
    return line !== '' && !exceedsQuestionLimit(line);
  };
  const setInvalid = (invalid: boolean) => {
    validation.textContent = invalid ? messages[siteLocale].length : '';
    if (invalid) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    input.setAttribute(
      'aria-describedby',
      invalid ? `${describedBy} ${validation.id}`.trim() : describedBy,
    );
  };
  // An error stays until the question is valid, not until the next key.
  input.addEventListener('input', () => {
    if (input.hasAttribute('aria-invalid')) setInvalid(!isValid());
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!button.disabled) form.requestSubmit();
  });

  reset.addEventListener('click', () => {
    active?.abort();
    active = undefined;
    history.length = 0;
    locale = siteLocale;
    chosenLocale = undefined;
    unknownCount = 0;
    output.replaceChildren();
    view.clear();
    reset.hidden = true;
    actions.replaceChildren(...topicButtons());
    setInvalid(false);
    input.value = '';
    button.disabled = false;
    input.focus();
  });

  const addSpeaker = (name: string) => {
    const label = document.createElement('span');
    label.className = 'sr-only';
    label.lang = locale;
    label.textContent = name;
    output.append(label);
  };
  const addTurn = (question: string, questionLang: Locale) => {
    addSpeaker(messages[locale].speakerYou);
    const asked = addParagraph(
      output,
      question,
      'bg-panel ml-auto w-fit max-w-[85%] rounded-xl px-3 py-2 whitespace-pre-wrap break-words',
    );
    asked.setAttribute('data-ask-user', '');
    asked.lang = questionLang;
    addSpeaker(messages[locale].speakerAsk);
    const reply = document.createElement('div');
    reply.className =
      'bg-surface max-w-[95%] space-y-2 rounded-xl border border-line px-3 py-2 break-words';
    reply.setAttribute('data-ask-reply', '');
    reply.lang = locale;
    output.append(reply);
    view.watch(reply);
    return reply;
  };

  /** Fills `reply` from the page alone; false when the gateway has to answer. */
  const answerLocally = (question: string, reply: HTMLElement) => {
    const small =
      chosenLocale && replyLanguage(question)
        ? languageReply(locale)
        : socialReply(question, locale);
    if (small) {
      addParagraph(reply, small);
      return true;
    }
    const topic = topicFor(question);
    if (topic) {
      showFacts(reply, topic.factIds, locale);
      history.push({ question, factIds: [...topic.factIds] });
      return true;
    }
    const cv = cvRequest(question, locale);
    if (!cv?.fileOnly) return false;
    addParagraph(reply, cvLead(locale));
    showCvFiles(reply, cv.order, locale);
    return true;
  };

  const answerFromGateway = async (question: string, reply: HTMLElement) => {
    const controller = new AbortController();
    active = controller;
    // A disabled button would drop the keyboard focus.
    if (document.activeElement === button) input.focus();
    button.disabled = true;
    reply.textContent = messages[locale].wait;
    try {
      const { status, factIds } = await askGateway(
        question,
        locale,
        history.slice(-MAX_HISTORY_TURNS),
        version,
        controller.signal,
      );
      if (active !== controller) return;
      reply.replaceChildren();
      if (status === 'unknown') {
        addParagraph(reply, unknownReply(locale, unknownCount++));
        actions.replaceChildren(...topicButtons());
      } else {
        if (status === 'related')
          addParagraph(reply, messages[locale].related, 'text-muted text-sm');
        showFacts(reply, factIds, locale);
        if (status === 'partial')
          addParagraph(reply, messages[locale].partial, 'text-muted text-sm');
      }
      const cv = cvRequest(question, locale);
      if (cv) showCvFiles(reply, cv.order, locale);
      history.push({ question, factIds });
    } catch (error) {
      if (active !== controller) return;
      const limited = error instanceof Unavailable && error.limited;
      reply.textContent = messages[locale][limited ? 'limited' : 'offline'];
      if (!input.value) input.value = question;
      const retry = actionButton(messages[locale].retry, question);
      retry.setAttribute('data-ask-retry', '');
      actions.replaceChildren(retry, ...topicButtons());
    }
    active = undefined;
    button.disabled = false;
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    if (!isValid()) return setInvalid(true);
    const question = input.value.trim().toWellFormed();
    input.value = '';
    setInvalid(false);
    setOpen(true);
    showTopics();
    reset.hidden = false;
    actions.replaceChildren();

    chosenLocale = replyLanguage(question) ?? chosenLocale;
    const questionLang = questionLocale(question, locale);
    locale = chosenLocale ?? questionLang;
    const reply = addTurn(question, questionLang);
    view.restart();
    view.scroll();
    if (!answerLocally(question, reply))
      await answerFromGateway(question, reply);
    else if (!history.length) actions.replaceChildren(...topicButtons());
    view.scroll();
  });
}
