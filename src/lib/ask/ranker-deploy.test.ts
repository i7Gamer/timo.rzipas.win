import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The Granite ranker service must stay private and weight-free. Without a
 * container run these text checks guard the contracts a review depends on.
 */
const ROOT = join(import.meta.dirname, '..', '..', '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');

const BASE = read('deploy/docker-compose.ask.yml');
const REMOTE = read('deploy/docker-compose.ask-remote.yml');
/** Upper bound of the model's measured cold start on the CPU host (about 40 s). */
const MEASURED_LOAD_SECONDS = 40;
const PUBLIC = read('deploy/docker-compose.ask-public.example.yml');
const RANKER_DOCKERFILE = read('services/ask/Dockerfile.ranker');
const GATEWAY_DOCKERFILE = read('services/ask/Dockerfile');
const CI = read('.github/workflows/ci.yml');

/** The text of one top-level compose service, up to the next one. */
function service(compose: string, name: string): string {
  const start = compose.search(new RegExp(`^  ${name}:`, 'm'));
  if (start < 0) throw new Error(`no service ${name}`);
  const rest = compose.slice(start + 1);
  const next = rest.search(/^ {2}[\w-]+:|^\S/m);
  return next < 0 ? rest : rest.slice(0, next);
}

describe('ask-ranker compose service', () => {
  const ranker = service(BASE, 'ask-ranker');

  it('is opt-in, so the CI smoke stack needs no weights', () => {
    expect(ranker).toMatch(/profiles: \[ranker\]/);
    expect(CI).not.toMatch(/--profile ranker/);
    expect(CI).not.toMatch(/ask-ranker/);
  });

  it('publishes no port and joins only the internal network', () => {
    expect(ranker).not.toMatch(/^\s*(ports|expose|network_mode):/m);
    expect(ranker).toMatch(/networks:\n\s+- inference\s*$/);
    expect(BASE).toMatch(/inference:\n\s+internal: true/);
  });

  it('mounts the weights read-only from the host', () => {
    expect(ranker).toMatch(
      /type: bind\n\s+source: \$\{ASK_GRANITE_DIR:-[^}]+\}\n\s+target: \/models\/granite\n\s+read_only: true/,
    );
    expect(ranker).toMatch(/^\s+read_only: true$/m);
  });

  it('leaves the gateway without a ranker unless a URL is set', () => {
    expect(service(BASE, 'ask')).toMatch(
      /ASK_RANKER_URL: \$\{ASK_RANKER_URL:-\}/,
    );
  });

  it('is healthy only once it serves /health, after the model has loaded', () => {
    expect(ranker).toMatch(
      /healthcheck:\s+test:\s+\[\s*CMD,\s*python,\s*-c,[^\]]*127\.0\.0\.1:4515\/health[^\]]*\]/,
    );
    for (const key of ['interval', 'timeout', 'start_period'])
      expect(ranker).toMatch(new RegExp(`^\\s+${key}: \\d+s$`, 'm'));
    expect(ranker).toMatch(/^\s+retries: \d+$/m);
  });

  it('gives the model time to load before failures count', () => {
    const seconds = (key: string) =>
      Number(ranker.match(new RegExp(`${key}: (\\d+)s`))?.[1]);
    const window =
      seconds('start_period') +
      seconds('interval') * Number(ranker.match(/retries: (\d+)/)?.[1]);
    expect(window).toBeGreaterThanOrEqual(MEASURED_LOAD_SECONDS);
  });

  it('starts the gateway only after a ranker that is part of the stack is healthy', () => {
    for (const compose of [BASE, REMOTE])
      expect(service(compose, 'ask')).toMatch(
        /depends_on:[\s\S]*ask-ranker:\n\s+condition: service_healthy\n\s+required: false/,
      );
  });

  it('is started by the public example, which points the gateway at it', () => {
    expect(PUBLIC).toMatch(/ASK_RANKER_URL: http:\/\/ask-ranker:4515/);
    expect(service(PUBLIC, 'ask-ranker')).toMatch(/profiles: !override \[\]/);
  });
});

describe('ranker image', () => {
  it('neither bakes in nor downloads the weights', () => {
    expect(RANKER_DOCKERFILE).not.toMatch(/\.onnx|tokenizer\.json/);
    expect(RANKER_DOCKERFILE).not.toMatch(/\b(curl|wget|huggingface)\b/i);
    expect(RANKER_DOCKERFILE).toMatch(/\/models\/granite/);
  });

  it('pins the base image by digest', () => {
    expect(RANKER_DOCKERFILE).toMatch(/^FROM python:\S+@sha256:[0-9a-f]{64}$/m);
  });

  it('pins the Python packages and runs unprivileged', () => {
    expect(RANKER_DOCKERFILE).toMatch(
      /onnxruntime==\S+ tokenizers==\S+ numpy==\S+/,
    );
    expect(RANKER_DOCKERFILE).toMatch(/^USER nobody$/m);
  });

  it('ships the catalogue it hashes, with the worker', () => {
    expect(RANKER_DOCKERFILE).toMatch(/COPY services\/ask\/granite\.py/);
    expect(RANKER_DOCKERFILE).toMatch(/COPY src\/data\/ask\/facts\.json/);
  });
});

describe('gateway image', () => {
  it('ships the modules the ranker URL needs', () => {
    expect(GATEWAY_DOCKERFILE).toMatch(/services\/ask\/ranker-check\.ts/);
    expect(GATEWAY_DOCKERFILE).toMatch(/services\/ask\/ranker-url\.ts/);
  });
});
