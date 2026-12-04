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

/** The words in front of a name that mark it as a technology ("use Go", "mit Go"). */
const CONTEXT_BEFORE = new Set(
  (
    'with in using use used uses write wrote writes written code coded program ' +
    'programmed know knows knew learn learned experience skills skill knowledge ' +
    'fluent proficient familiar like mit von auf nutzt nutzen benutzt verwendet ' +
    'kennt beherrscht kann erfahrung kenntnisse vertraut programmiert geschrieben'
  ).split(' '),
);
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
const LAST_WORD = new RegExp(String.raw`([${LETTER}]+)[^${LETTER}]*$`, 'u');
const NEXT_WORD = new RegExp(String.raw`^[^${LETTER}]{0,2}([${LETTER}]+)`, 'u');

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
    String.raw`(?<![${LETTER}])${source}(?![${LETTER}+#&])`,
    `${flags}gu`,
  );
}

const patterns = TECHNOLOGIES.flatMap((technology) =>
  technology.forms.map((form) => ({
    technology,
    pattern: formPattern(form, technology.ambiguous ? '' : 'i'),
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
  { start, end }: Hit,
  sure: readonly Hit[],
) {
  const before = question.slice(0, start);
  if (CONTEXT_BEFORE.has(LAST_WORD.exec(before)?.[1].toLowerCase() ?? ''))
    return true;
  if (
    CONTEXT_AFTER.has(
      NEXT_WORD.exec(question.slice(end))?.[1]?.toLowerCase() ?? '',
    )
  )
    return true;
  const joiner = LIST_JOINER.exec(before);
  return (
    joiner !== null && sure.some((hit) => hit.end === start - joiner[0].length)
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
  const contained = (hit: Hit) =>
    hits.some(
      (other) =>
        other !== hit &&
        other.start <= hit.start &&
        hit.end <= other.end &&
        other.end - other.start > hit.end - hit.start,
    );
  const outer = hits.filter((hit) => !contained(hit));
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
