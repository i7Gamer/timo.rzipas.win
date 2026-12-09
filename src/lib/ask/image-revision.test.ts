// Lane 1 P1: the build revision is baked into each final image as a label (a
// build arg), so the receipt can read it from the image by ID. A container
// label is only a shell variable and proves nothing about the image.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const REVISION_LABEL = 'org.opencontainers.image.revision';
const read = (path: string) => readFileSync(path, 'utf8');

/** The text of the last build stage (the one that becomes the image). */
const finalStage = (dockerfile: string) =>
  dockerfile.split(/^FROM /m).at(-1) ?? '';

describe.each([
  ['Dockerfile', 'PUBLIC_BUILD_SHA'],
  ['services/ask/Dockerfile', 'GIT_REVISION'],
])('%s', (path, arg) => {
  const stage = finalStage(read(path));
  it('declares the revision build arg in the final stage', () => {
    expect(stage).toMatch(new RegExp(`^ARG ${arg}=""$`, 'm'));
  });
  it('writes it to the image revision label', () => {
    expect(stage).toMatch(
      new RegExp(`^LABEL ${REVISION_LABEL}=["']?\\$\\{?${arg}\\}?["']?$`, 'm'),
    );
  });
});

describe('the public Compose example', () => {
  const compose = read('deploy/docker-compose.ask-public.example.yml');
  it('passes the revision as build args to both images', () => {
    expect(compose).toMatch(/PUBLIC_BUILD_SHA: \$\{GIT_REVISION:\?/);
    expect(compose).toMatch(/GIT_REVISION: \$\{GIT_REVISION:\?/);
  });
  it('sets no revision label on the containers', () => {
    expect(compose).not.toMatch(/^\s*labels:/m);
    expect(compose).not.toMatch(
      new RegExp(String.raw`^\s*${REVISION_LABEL}:`, 'm'),
    );
  });
  it('does not pin the image tags', () => {
    expect(compose).not.toMatch(/^\s*image:/m);
  });
  it('uses only documentation-range hosts', () => {
    expect(compose).toContain('ask.example.org');
    expect(compose).toContain('192.0.2.');
  });
});

describe('the provenance-only Compose override', () => {
  const compose = read('deploy/docker-compose.ask.provenance.yml');
  it.each([
    ['website', 'PUBLIC_BUILD_SHA'],
    ['ask', 'GIT_REVISION'],
  ])('sets the %s build arg %s from GIT_REVISION', (service, arg) => {
    const block = compose.split(new RegExp(`^  ${service}:$`, 'm'))[1] ?? '';
    expect(block).toContain(`${arg}: ${'$'}{GIT_REVISION:?`);
  });
  it('adds nothing but build args: no image, ports, networks or environment', () => {
    const body = compose.replace(/^#.*$/gm, '');
    for (const key of ['image:', 'ports:', 'networks:', 'environment:'])
      expect(body).not.toContain(key);
  });
});
