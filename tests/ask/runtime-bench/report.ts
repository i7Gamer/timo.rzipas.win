// Short Markdown view of a BenchReport.
import type { GroupStats } from './metrics.ts';
import type { BenchReport, ColdResult } from './run.ts';

const PERCENT = 100;
const ms = (value: number | null) =>
  value === null ? 'n/a' : String(Math.round(value));
const pct = (value: number | null) =>
  value === null ? 'n/a' : `${Math.round(value * PERCENT)}%`;
const cold = (result: ColdResult) =>
  ms(result.ms) +
  (result.outcome === 'validated' ? '' : ` (${result.outcome})`);

export function renderMarkdown(report: BenchReport) {
  const { settings, deadlines } = report;
  const rows = report.combos.flatMap((combo) =>
    (['en', 'de', 'all'] as const).map((group) => {
      const stats: GroupStats = combo.warm[group];
      const coldCell =
        group === 'all' ? ms(combo.cold.worstMs) : cold(combo.cold[group]);
      return (
        `| ${combo.runtime} | ${combo.model} | ${group} | ${stats.n} ` +
        `| ${coldCell} | ${ms(stats.medianMs)} | ${ms(stats.p95Ms)} ` +
        `| ${ms(stats.allAttemptP95Ms)} | ${pct(stats.completionRate)} ` +
        `| ${stats.timeouts} | ${stats.invalid + stats.errors} ` +
        `| ${pct(stats.accuracy)} | ${stats.unsupported} |`
      );
    }),
  );
  return [
    '# Ask selector runtime benchmark',
    '',
    `Run kind: ${report.kind}.`,
    `Generated ${report.generatedAt} on ${report.host.cpu} ` +
      `(${report.host.logicalCpus} logical CPUs, ${report.host.memoryGb} GB).`,
    `Settings: threads ${settings.threads}, context ${settings.contextTokens}, ` +
      `output cap ${settings.maxOutputTokens}, ` +
      `${settings.gpu ? 'GPU offload' : 'CPU only'}, ` +
      `selector deadline ${deadlines.selectorMs} ms, ${report.passes} warm pass(es), ` +
      `${report.caseCounts.all} cases (${report.caseCounts.en} EN, ${report.caseCounts.de} DE).`,
    `Identical, matched requests for every combination: yes ` +
      `(set ${report.requestSetSha256.slice(0, 12)}).`,
    ...report.models.map(
      (model) =>
        `Model ${model.model}: Ollama tag ${model.ollamaTag}, digest ${model.ollamaDigest ?? 'n/a'}, ` +
        `GGUF SHA-256 ${model.ggufSha256 ?? 'n/a'}.`,
    ),
    '',
    '| Runtime | Model | Lang | n | Cold ms | Warm median ms | Warm p95 ms (success only) | Warm p95 ms (all attempts) | Completed | Timeouts | Invalid/errors | Correct | Unsupported |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    'Times are for validated answers; cold is model unloaded, then the first request (llama-server includes its launch and load); cold "all" is the worse language.',
    '',
    report.verdict
      ? report.verdict.line
      : `No recommendation: this ${report.kind} run is not evidence. Only a full-local run with verified models can recommend.`,
    '',
  ].join('\n');
}
