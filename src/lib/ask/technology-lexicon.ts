import { normalize } from './catalog.ts';

/**
 * A technology the question may name. `forms` are its canonical name and
 * aliases as people write them (hyphen, space and dot variants are matched
 * loosely). An `ambiguous` name is also an ordinary word or letter ("Go", "R",
 * "Swift", "Spring", "Rust", "Express"): it counts only in a technology
 * context, see `inTechnologyContext`.
 */
interface Technology {
  name: string;
  forms: readonly string[];
  ambiguous?: boolean;
}

const tech = (
  name: string,
  forms: readonly string[] = [],
  ambiguous = false,
): Technology => ({ name, forms: [name, ...forms], ambiguous });

/** The ambiguous ones are matched case-sensitively, in their written form. */
export const TECHNOLOGIES: readonly Technology[] = [
  // Languages
  tech('Java'),
  tech('JavaScript', ['JS']),
  tech('TypeScript'),
  tech('Python'),
  tech('C#', ['C Sharp', 'CSharp']),
  tech('C++', ['CPP']),
  tech('F#', ['F Sharp', 'FSharp']),
  tech('C', [], true),
  tech('Go', ['Golang'], true),
  tech('R', [], true),
  tech('Rust', [], true),
  tech('Swift', [], true),
  tech('Julia', [], true),
  tech('Dart', [], true),
  tech('Ruby'),
  tech('PHP'),
  tech('Kotlin'),
  tech('Scala'),
  tech('Perl'),
  tech('Haskell'),
  tech('Elixir'),
  tech('Lua'),
  tech('MATLAB'),
  tech('Bash'),
  tech('PowerShell'),
  tech('Objective-C'),
  tech('SQL'),
  tech('HTML'),
  tech('CSS'),
  // Frameworks and libraries
  tech('Flask'),
  tech('Flask-Login', ['Flask Login']),
  tech('Flask-RESTX', ['Flask RESTX']),
  tech('Flask-SQLAlchemy', ['Flask SQLAlchemy']),
  tech('Flask-Security', ['Flask Security']),
  tech('Flask-WTF', ['Flask WTF']),
  tech('Flask-CORS', ['Flask CORS']),
  tech('Flask-Migrate', ['Flask Migrate']),
  tech('Werkzeug'),
  tech('Jinja', ['Jinja2']),
  tech('Gunicorn'),
  tech('Celery'),
  tech('Pydantic'),
  tech('Pandas'),
  tech('NumPy'),
  tech('Bootstrap'),
  tech('Tailwind', ['Tailwind CSS']),
  tech('Playwright'),
  tech('Selenium'),
  tech('Vitest'),
  tech('Jest'),
  tech('SQLAlchemy'),
  tech('Django'),
  tech('FastAPI'),
  tech('Spring Boot', ['SpringBoot']),
  tech('Spring', [], true),
  tech('Hibernate'),
  tech('Vaadin'),
  tech('Java Swing', ['Swing']),
  tech('JavaFX'),
  tech('JUnit'),
  tech('Mockito'),
  tech('Angular'),
  tech('React'),
  tech('Vue', ['Vue.js']),
  tech('Svelte'),
  tech('jQuery'),
  tech('Node.js', ['NodeJS', 'Node']),
  tech('Express.js', ['ExpressJS']),
  tech('Express', [], true),
  tech('ASP.NET', ['ASP NET']),
  tech('.NET', ['dotnet'], true),
  tech('Laravel'),
  tech('Ruby on Rails', ['Rails']),
  tech('Qt'),
  tech('Unity'),
  tech('Unreal Engine', ['Unreal']),
  tech('Godot'),
  tech('Blender'),
  // Data
  tech('MySQL'),
  tech('PostgreSQL', ['Postgres']),
  tech('SQLite'),
  tech('MS-SQL', ['MSSQL', 'SQL Server']),
  tech('MongoDB'),
  tech('Redis'),
  tech('Elasticsearch'),
  tech('Oracle', ['Oracle DB'], true),
  // Tools and operations
  tech('Docker'),
  tech('Kubernetes'),
  tech('Linux'),
  tech('nginx'),
  tech('Git'),
  tech('GitHub Actions'),
  tech('Jenkins'),
  tech('Grafana'),
  tech('Terraform'),
  tech('Ansible'),
  tech('Maven'),
  tech('Gradle'),
  tech('Webpack'),
];

/**
 * German words directly in front of a name that mark it as a technology
 * ("mit Go"). They are rare as plain words, so a lowercase name may follow.
 */
const GERMAN_PREPOSITION_BEFORE = new Set(
  'mit von auf kennt beherrscht erfahrung kenntnisse vertraut'.split(' '),
);
/** The words directly in front of a name that mark it as a technology ("use Go", "mit Go"). */
const PREPOSITION_BEFORE = new Set([
  ...GERMAN_PREPOSITION_BEFORE,
  ...'with in using like'.split(' '),
]);
/**
 * Packages that extend a framework under a hyphenated name ("Flask-RESTful",
 * "Django-REST"). An unlisted one is its own unrecorded technology and never
 * the framework it extends.
 */
const EXTENDABLE = new Set(['Flask', 'Django']);
const EXTENSION = /^-([\p{L}][\p{L}\p{N}]*)/u;
/** Usage verbs that put a technology after them within the window ("use the Go", "wrote Rust"). */
const USAGE_BEFORE = new Set(
  (
    'use used uses write wrote writes written code coded program programmed ' +
    'know knows knew learn learned experience skills skill knowledge fluent ' +
    'proficient familiar nutzt nutzen benutzt verwendet kann programmiert ' +
    'geschrieben'
  ).split(' '),
);
/**
 * Usage words that follow a name within the window, passive or verb-final:
 * "Was Rust used for X", "für X Rust verwendet", "X in Rust geschrieben",
 * and the stem of "Rust-basiert" / "Rust-based".
 */
const USAGE_AFTER = new Set(
  (
    'used using written built coded programmed implemented developed based ' +
    'powered verwendet benutzt genutzt eingesetzt geschrieben programmiert ' +
    'gebaut entwickelt umgesetzt basiert basierend'
  ).split(' '),
);
/**
 * Words that make the whole question one about a project's technology
 * ("part of the stack", "depends on", "requires", "läuft auf"): any
 * capitalised ambiguous name in it is then a technology, wherever it stands.
 */
const STACK_QUESTION = new Set(
  (
    'stack stacks techstack dependency dependencies depend depends require ' +
    'requires required include includes run runs running powered ' +
    'abhängigkeit abhängigkeiten abhaengigkeit abhaengigkeiten hängt haengt ' +
    'benötigt braucht enthält läuft laeuft'
  ).split(' '),
);
/** The words after a lowercase name that open its place in a stack ("rust in its stack"). */
const STACK_SLOT_OPENING = new Set('in im part teil of von'.split(' '));
/** The words that name a stack. */
const STACK_NOUNS = new Set('stack techstack'.split(' '));
/** How many words on either side of a name can carry its usage context. */
const USAGE_WINDOW = 4;
/** The words after a name that mark it as a technology ("Go code", "Rust-Projekte"). */
const CONTEXT_AFTER = new Set(
  (
    'code programming programmierung plugin plugins project projects app apps ' +
    'application applications framework library libraries developer development ' +
    'plug entwicklung script scripts backend frontend programm programme projekt ' +
    'projekte anwendung anwendungen programmiersprache language lang'
  ).split(' '),
);
/** Joiners that continue a list of technologies ("Python, Go and Rust"). */
const LIST_JOINER = /\s*(?:,|&|\/|\+|\band\b|\bund\b|\bor\b|\boder\b)\s*$/i;
const LETTER = String.raw`\p{L}\p{N}`;
const WORD = new RegExp(String.raw`[${LETTER}]+`, 'gu');
/** Lowercase words of a text, in order. */
const wordsOf = (text: string) =>
  (text.match(WORD) ?? []).map((word) => word.toLowerCase());

interface Hit {
  technology: Technology;
  start: number;
  end: number;
}

const escape = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A form as a loose pattern: a space, hyphen or nothing between its parts, optional dots. */
function formPattern(form: string, flags: string) {
  const source = escape(form)
    .replaceAll(/\\\.|\./g, '\\.?')
    .replaceAll(/[ -]/g, '[\\s-]?');
  return new RegExp(
    String.raw`(?<![${LETTER}])${source}(?![${LETTER}+#])(?!&[${LETTER}](?![${LETTER}+#]))`,
    `${flags}gu`,
  );
}

const patterns = TECHNOLOGIES.flatMap((technology) =>
  technology.forms.map((form) => ({
    technology,
    pattern: formPattern(form, 'i'),
  })),
);

/**
 * Whether an ambiguous name stands in a technology context: after a skill,
 * use or writing word ("use Go", "mit Rust"), before a work noun ("Go code",
 * "Rust-Projekte"), or in a list with an unambiguous technology
 * ("Python, Go"). Anywhere else ("Did Timo go", "Plan C") it is a plain word.
 */
function inTechnologyContext(
  question: string,
  { start, end, technology }: Hit,
  sure: readonly Hit[],
) {
  const before = question.slice(0, start);
  // A lowercase ambiguous word ("rust", "go") is an ordinary word unless the
  // words around it use it as a technology.
  const lowercase = !technology.forms.includes(question.slice(start, end));
  // A capital at a sentence start says nothing ("Go ahead"), so it needs more.
  const startsSentence = !/[^\s.!?]\s*$/.test(before);
  if (
    !lowercase &&
    !startsSentence &&
    wordsOf(question).some((word) => STACK_QUESTION.has(word))
  )
    return true;
  const left = wordsOf(before).slice(-USAGE_WINDOW);
  const right = wordsOf(question.slice(end)).slice(0, USAGE_WINDOW);
  if (
    (lowercase ? GERMAN_PREPOSITION_BEFORE : PREPOSITION_BEFORE).has(
      left.at(-1) ?? '',
    ) ||
    left.some((word) => USAGE_BEFORE.has(word)) ||
    right.some((word) => CONTEXT_AFTER.has(word) || USAGE_AFTER.has(word))
  )
    return true;
  // "have rust in its stack", "is rust part of the stack", "rust im Stack".
  if (
    lowercase &&
    STACK_SLOT_OPENING.has(right[0] ?? '') &&
    right.some((word) => STACK_NOUNS.has(word))
  )
    return true;
  const joiner = LIST_JOINER.exec(before);
  return (
    !lowercase &&
    joiner !== null &&
    sure.some((hit) => hit.end === start - joiner[0].length)
  );
}

/** The technologies a question names, longest name first where names overlap. */
export function technologiesNamed(question: string): Technology[] {
  const hits: Hit[] = patterns.flatMap(({ technology, pattern }) =>
    [...question.matchAll(pattern)].map((match) => ({
      technology,
      start: match.index,
      end: match.index + match[0].length,
    })),
  );
  const extensions = hits.flatMap((hit) => {
    const extension = EXTENSION.exec(question.slice(hit.end));
    if (
      !EXTENDABLE.has(hit.technology.name) ||
      !extension ||
      USAGE_AFTER.has(extension[1].toLowerCase()) ||
      CONTEXT_AFTER.has(extension[1].toLowerCase()) ||
      hits.some((other) => other.start === hit.start && other.end > hit.end)
    )
      return [];
    return [
      {
        technology: tech(`${hit.technology.name}${extension[0]}`),
        start: hit.start,
        end: hit.end + extension[0].length,
      },
    ];
  });
  hits.push(...extensions);
  const contained = (hit: Hit) =>
    hits.some(
      (other) =>
        other !== hit &&
        other.start <= hit.start &&
        hit.end <= other.end &&
        other.end - other.start > hit.end - hit.start,
    );
  const outer = hits.filter((hit) => !contained(hit));
  // A lowercase form of an ambiguous name needs its slot like a capitalised one.
  const named = outer
    .filter(({ technology }) => !technology.ambiguous)
    .sort((a, b) => a.start - b.start);
  // Ambiguous names join in order, so "Python, Go and Rust" chains from Python.
  for (const hit of outer
    .filter(({ technology }) => technology.ambiguous)
    .sort((a, b) => a.start - b.start))
    if (inTechnologyContext(question, hit, named)) named.push(hit);
  return [
    ...new Map(
      named
        .sort((a, b) => a.start - b.start)
        .map(({ technology }) => [technology.name, technology]),
    ).values(),
  ];
}

/**
 * Whether the question names a lexicon technology that the evidence never
 * states: every word of its name or of one alias must be a word of the
 * evidence. "Flask-Login" is not recorded by "Flask" alone, "C++" not by "C#".
 * This holds wherever the name stands, whatever grammar surrounds it.
 */
export function namesUnrecordedTechnology(
  question: string,
  vocabulary: readonly string[],
) {
  const known = new Set(vocabulary);
  return technologiesNamed(question).some(
    ({ forms }) =>
      !forms.some((form) =>
        normalize(form)
          .split(' ')
          .every((word) => known.has(word)),
      ),
  );
}
