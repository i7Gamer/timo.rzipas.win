// Asks the configured model every question of the given sets and scores the
// facts it picks. Uses the gateway's own model settings and prompt:
//
//   ASK_LLAMA_URL=http://… ASK_LLAMA_API_KEY_FILE=… \
//     node tests/ask/evaluate.ts [--report file.json] [set …]
//
// Sets are the files in tests/ask/questions; without one, `visitor`,
// `development` and `regression` run. `final` is an independent check: run it
// once per model or prompt you intend to ship, and never tune against it.
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { connectModel, WARMUP_TIMEOUT_MS } from '../../services/ask/model.ts';
import { corpusVersion } from '../../src/lib/ask/version.ts';
import { judge, LIMITS, parseQuestions, summarize } from './score.ts';

const DEFAULT_SETS = ['visitor', 'development', 'regression'];
/** Generous: slow answers are measured, not cut off. */
const ANSWER_TIMEOUT_MS = 60_000;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    report: { type: 'string' },
    // Splits a slow run over several processes: --part 1/2, --part 2/2.
    part: { type: 'string', default: '1/1' },
  },
});
const [part, parts] = values.part.split('/').map(Number);
const model = connectModel(process.env);
await model.warmUp(AbortSignal.timeout(WARMUP_TIMEOUT_MS));

const report = [];
let accurate = true;
let fast = true;
for (const set of positionals.length ? positionals : DEFAULT_SETS) {
  const file = new URL(`questions/${set}.json`, import.meta.url);
  const questions = parseQuestions(JSON.parse(await readFile(file, 'utf8')));
  const rows = [];
  for (const question of questions.filter(
    (_, index) => index % parts === part - 1,
  )) {
    const started = performance.now();
    const { facts, status } = await model.answer(
      question.question,
      question.locale,
      question.history ?? [],
      AbortSignal.timeout(ANSWER_TIMEOUT_MS),
    );
    const ms = Math.round(performance.now() - started);
    const verdict = judge(question, facts);
    rows.push({ set, id: question.id, verdict, facts, status, ms });
    if (verdict !== 'right')
      console.log(
        `${verdict.padEnd(6)} ${question.id}: ${question.question}\n       got ${facts.join(', ') || 'unknown'}; wanted ${question.acceptableIds.map((ids) => ids.join(' + ') || 'unknown').join(' or ')}`,
      );
  }
  const total = summarize(rows);
  console.log(
    `${set}: ${total.right}/${total.total} right, ${total.extra} with an extra fact, ${total.wrong} wrong, ${total.missed} missed, p95 ${total.p95Ms} ms`,
  );
  accurate &&= total.accurate;
  fast &&= total.fast;
  report.push(...rows);
}
if (values.report)
  await writeFile(
    values.report,
    JSON.stringify({ model: model.name, corpusVersion, rows: report }, null, 2),
  );
console.log(
  `Accuracy (at least ${LIMITS.minRight * 100}% right, at most ${LIMITS.maxWrong * 100}% wrong in every set): ${accurate ? 'pass' : 'FAIL'}`,
);
console.log(
  `Speed (p95 at most ${LIMITS.p95Ms} ms in every set): ${fast ? 'pass' : 'FAIL'}`,
);
process.exitCode = accurate && fast ? 0 : 1;
