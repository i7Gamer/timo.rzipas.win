// R2: the direct route is proven only by a configured direct stack (never the
// gateway that still points at the closed proxy) that answers a control
// question the reviewed fallback cannot answer, with the intended public
// origin and Host, a model-mode frontend read from the built pages, and the
// same live model process. Anything less stays staging only.
import { describe, expect, it } from 'vitest';
import {
  buildReceipt,
  directRouteBlockers,
  type DirectProof,
} from '../../../tests/ask/receipt.ts';
import { joinPhases } from '../../../tests/ask/release-run.ts';
import { prepareQuestion } from '../../../services/ask/selection.ts';
import {
  DIRECT_CONTROL,
  directProof,
  evidence,
  HOST,
  INSTANCE,
  OTHER_INSTANCE,
} from './release-evidence.ts';

type Over = Partial<{
  [K in keyof DirectProof]: Partial<DirectProof[K]> | DirectProof[K];
}>;
const withProof = (over: Over) => {
  const base = directProof();
  const merged = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(over)) {
    const current = merged[key];
    merged[key] =
      value && typeof value === 'object' && current && !Array.isArray(value)
        ? { ...(current as object), ...value }
        : value;
  }
  return { host: HOST, modelCalls: 1, proof: merged as unknown as DirectProof };
};
const blockersFor = (direct: unknown) =>
  directRouteBlockers(direct as never, HOST, INSTANCE);

describe('the control question', () => {
  it('is one the reviewed fallback cannot answer', () => {
    const { fallback } = prepareQuestion(DIRECT_CONTROL.question, 'en');
    expect(fallback.status).toBe('unknown');
    expect(fallback.claims.map(({ id }) => id)).not.toContain(
      DIRECT_CONTROL.fact,
    );
  });
});

describe('directRouteBlockers: what proves the direct path', () => {
  it('passes a fully proven direct stack', () => {
    expect(blockersFor(withProof({}))).toEqual([]);
  });

  it('is staging only without any proof, and says why', () => {
    const blockers = blockersFor({ host: HOST, modelCalls: 1 });
    expect(blockers).toHaveLength(1);
    expect(blockers[0]).toMatch(/^staging only: .*explicitly configured/);
  });

  it.each([
    [
      'a closed-proxy configuration',
      { stack: { gatewayUrl: 'http://192.0.2.20:11500/' } },
      /closed proxy/,
    ],
    [
      'no configured direct gateway',
      { stack: { gatewayUrl: null } },
      /no direct gateway/,
    ],
    [
      'an origin mismatch',
      { stack: { origin: 'https://evil.example' } },
      /origin .*evil.example.*not the public origin/,
    ],
    [
      'a Host mismatch',
      { stack: { host: 'evil.example' } },
      /Host evil.example/,
    ],
    [
      'no intended public origin',
      { stack: { publicOrigin: null, publicHost: null } },
      /public origin/,
    ],
    [
      'an Ask-off frontend with a reachable API',
      { frontend: { en: 'off' } },
      /en frontend.*off/,
    ],
    [
      'an unread German page',
      { frontend: { de: null } },
      /de frontend.*not observed/,
    ],
    [
      'a ranking-only call (counter up, no answer)',
      { control: { status: 'unknown', fact: null, source: null } },
      /fallback or unknown/,
    ],
    [
      'a fallback answer',
      { control: { status: 'partial' } },
      /fallback or unknown/,
    ],
    [
      'a wrong fact',
      { control: { fact: 'other-fact' } },
      /fact other-fact, not/,
    ],
    [
      'a wrong source',
      { control: { source: 'other-source' } },
      /source other-source, not/,
    ],
    [
      'a control that used no model call',
      { control: { modelCalls: 0 } },
      /control question did not use the model/,
    ],
    [
      'a replaced process',
      { instance: OTHER_INSTANCE },
      /model process was replaced/,
    ],
    ['no observed listener', { instance: null }, /listener was not observed/],
    ['a fixture collector', { collector: 'fixture' }, /live collector/],
  ] as const)('stays staging only on %s', (_name, over, message) => {
    const blockers = blockersFor(withProof(over as Over));
    expect(blockers.length).toBeGreaterThan(0);
    expect(blockers.every((text) => text.startsWith('staging only: '))).toBe(
      true,
    );
    expect(blockers.join('\n')).toMatch(message);
  });

  it('a counter change alone is not a successful selector', () => {
    const blockers = blockersFor({
      ...withProof({}),
      proof: {
        ...directProof(),
        control: {
          ...directProof().control,
          status: null,
          fact: null,
          source: null,
        },
      },
    });
    expect(blockers.join('\n')).toMatch(/fallback or unknown/);
  });

  it('never makes a receipt releasable', () => {
    const receipt = buildReceipt(
      evidence('gate', { directRoute: withProof({ frontend: { en: 'off' } }) }),
    );
    expect(receipt.releasable).toBe(false);
    expect(receipt.stagingOnly).toBe(true);
  });
});

describe('the recovery phase is judged on its own evidence', () => {
  const OK = { gate: { exitCode: 0 }, recovery: { exitCode: 0 } };
  const joined = (recovery: ReturnType<typeof evidence>) =>
    joinPhases(evidence('gate'), recovery, {}, OK);
  const join = (recovery: ReturnType<typeof evidence>) =>
    joined(recovery).blockers.join('\n');

  it('passes matching phases', () => {
    expect(joined(evidence('recovery')).blockers).toEqual([]);
  });

  it('fails a recovery whose collector is a fixture', () => {
    expect(
      join(evidence('recovery', { collector: 'fixture' } as never)),
    ).toMatch(/recovery phase: .*fixture or test adapter/);
  });

  it('fails a recovery with no collector recorded', () => {
    expect(
      join(evidence('recovery', { collector: undefined } as never)),
    ).toMatch(/recovery phase: .*collector was not recorded/);
  });

  it('fails a recovery whose chat template digest is wrong', () => {
    expect(
      join(
        evidence('recovery', {
          template: { observedSha256: 'f'.repeat(64) },
        }),
      ),
    ).toMatch(/recovery phase: .*chat template differs/);
  });

  it('fails a recovery whose weights digest is wrong', () => {
    expect(
      join(
        evidence('recovery', { weights: { observedSha256: 'f'.repeat(64) } }),
      ),
    ).toMatch(/recovery phase: .*weights/);
  });
});

describe('the site pages decide the frontend mode', () => {
  it.each(['en', 'de'] as const)(
    'blocks a gate whose %s page has no Ask panel',
    (locale) => {
      const site = { en: 'local', de: 'local', [locale]: 'off' };
      const receipt = buildReceipt(evidence('gate', { observedSite: site }));
      expect(receipt.blockers.join('\n')).toMatch(
        new RegExp(`the ${locale} site has no Ask panel`),
      );
      expect(receipt.releasable).toBe(false);
    },
  );
});
