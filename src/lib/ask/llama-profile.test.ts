// The reviewed llama-server runtime profiles (deploy/llama/profiles): a strict
// loader, the expected profile chosen by the alias under test, and the server
// context kept apart from the per-request budget.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_LLAMA_ALIAS } from '../../../services/ask/llama.ts';
import { SELECTOR_CONTEXT_TOKENS } from '../../../services/ask/ollama.ts';
import {
  expectedProfileFor,
  loadLlamaProfiles,
  parseLlamaProfile,
  profileByName,
  PROFILE_SCHEMA_VERSION,
} from '../../../tests/ask/llama-server.ts';

const GEMMA = 'gemma4-e4b';
const QWEN = 'qwen3-1.7b';
const valid = () => ({ ...profileByName(GEMMA) });
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});
const profileDir = (files: Record<string, unknown>) => {
  const dir = mkdtempSync(join(tmpdir(), 'llama-profiles-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files))
    writeFileSync(
      join(dir, name),
      typeof body === 'string' ? body : JSON.stringify(body),
    );
  return dir;
};

describe('the reviewed profiles', () => {
  it('load both approved models', () => {
    expect(
      loadLlamaProfiles()
        .map(({ name }) => name)
        .sort(),
    ).toEqual([GEMMA, QWEN]);
  });

  it('give the server context apart from the request budget', () => {
    expect(profileByName(GEMMA).contextTokens).toBeGreaterThan(
      SELECTOR_CONTEXT_TOKENS,
    );
    expect(profileByName(QWEN).contextTokens).toBe(SELECTOR_CONTEXT_TOKENS);
  });

  it("pin the gateway's default alias to the gemma profile", () => {
    expect(profileByName(GEMMA).alias).toBe(DEFAULT_LLAMA_ALIAS);
  });

  it('name an alias made of the profile name and its GGUF digest', () => {
    for (const { name, alias, ggufSha256 } of loadLlamaProfiles())
      expect(alias).toBe(`${name}@sha256-${ggufSha256}`);
  });
});

describe('parseLlamaProfile', () => {
  it('accepts the exact schema', () => {
    expect(parseLlamaProfile(valid())).toEqual(valid());
  });

  it('rejects a wrong schema version', () => {
    expect(() =>
      parseLlamaProfile({
        ...valid(),
        schemaVersion: PROFILE_SCHEMA_VERSION + 1,
      }),
    ).toThrow(/schemaVersion/);
  });

  it('rejects an unknown field', () => {
    expect(() => parseLlamaProfile({ ...valid(), extra: 1 })).toThrow(
      /unknown field extra/,
    );
  });

  it.each(Object.keys(valid()))('rejects a missing %s', (field) => {
    const profile: Record<string, unknown> = valid();
    delete profile[field];
    expect(() => parseLlamaProfile(profile)).toThrow(new RegExp(field));
  });

  it.each([
    ['contextTokens', '4096'],
    ['contextTokens', 0],
    ['contextTokens', 1.5],
    ['parallelSlots', 0],
    ['alias', ''],
    ['backend', 'ollama'],
    ['ggufSha256', 'abc'],
    ['templateSha256', 'ABC'],
  ])('rejects %s = %j', (field, value) => {
    expect(() => parseLlamaProfile({ ...valid(), [field]: value })).toThrow(
      new RegExp(field),
    );
  });

  it.each([null, [], 'text', 4])('rejects a non-object (%j)', (value) => {
    expect(() => parseLlamaProfile(value)).toThrow(/object/);
  });
});

describe('loadLlamaProfiles', () => {
  it('reads every json file in the directory', () => {
    const dir = profileDir({ 'a.json': valid(), 'readme.txt': 'ignored' });
    expect(loadLlamaProfiles(dir)).toEqual([valid()]);
  });

  it('names the file that is invalid', () => {
    const dir = profileDir({ 'bad.json': { ...valid(), extra: 1 } });
    expect(() => loadLlamaProfiles(dir)).toThrow(/bad\.json/);
  });

  it('names a file that is not JSON', () => {
    const dir = profileDir({ 'broken.json': '{' });
    expect(() => loadLlamaProfiles(dir)).toThrow(/broken\.json/);
  });

  it('refuses two profiles with the same alias', () => {
    const dir = profileDir({ 'a.json': valid(), 'b.json': valid() });
    expect(() => loadLlamaProfiles(dir)).toThrow(/same alias/);
  });
});

describe('expectedProfileFor', () => {
  it('selects the profile by the alias under test', () => {
    expect(expectedProfileFor(profileByName(GEMMA).alias)).toMatchObject({
      contextTokens: profileByName(GEMMA).contextTokens,
      parallelSlots: 1,
    });
    expect(expectedProfileFor(profileByName(QWEN).alias)).toMatchObject({
      contextTokens: profileByName(QWEN).contextTokens,
    });
  });

  it('has none for an alias without a reviewed profile', () => {
    expect(expectedProfileFor('other@sha256-' + 'c'.repeat(64))).toBeNull();
  });

  it('looks in the profiles it is given', () => {
    expect(expectedProfileFor(valid().alias, [])).toBeNull();
  });
});

describe('profileByName', () => {
  it('throws for an unknown name', () => {
    expect(() => profileByName('nope')).toThrow(/nope/);
  });
});
