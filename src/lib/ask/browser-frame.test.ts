import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { frameOf } from './browser';

const FRAMES = {
  en: {
    before: ['Both are Timo’s side projects.', 'Mostly   self hosted.'],
    after: ['Nothing else is\nstored here,\t as yet.'],
    spaced: ['Both are Timo’s side projects.', 'Mostly self hosted.'],
    settled: ['Nothing else is stored here, as yet.'],
  },
  de: {
    before: ['Beides sind Timos Nebenprojekte.', 'Meist   selbst gehostet.'],
    after: ['Sonst ist\nnichts gespeichert,\t bisher.'],
    spaced: ['Beides sind Timos Nebenprojekte.', 'Meist selbst gehostet.'],
    settled: ['Sonst ist nichts gespeichert, bisher.'],
  },
} as const;

const reply = (html: string) => {
  const window = new Window();
  window.document.body.innerHTML = `<div id="r">${html}</div>`;
  return window.document.getElementById('r') as unknown as HTMLElement;
};

describe('frameOf', () => {
  it.each(['en', 'de'] as const)(
    'keeps the %s text around the sources, whitespace collapsed',
    (locale) => {
      const { before, after, spaced, settled } = FRAMES[locale];
      const html =
        before.map((text) => `<p>${text}</p>`).join('') +
        '<div class="space-y-1"><p>Inside</p><a data-ask-citation href="/x/">X</a></div>' +
        '<div class="space-y-1"><a data-ask-citation href="/y/">Y</a></div>' +
        after.map((text) => `<p>${text}</p>`).join('');
      expect(frameOf(reply(html))).toEqual({
        before: spaced,
        after: settled,
      });
    },
  );

  it('leaves out links, excerpts and empty blocks', () => {
    const html =
      '<p>Lead</p><a href="/z/">Z</a><p>  </p><details><p>Hidden</p></details>' +
      '<div class="space-y-1"><a data-ask-citation href="/x/">X</a></div>' +
      '<p>Tail</p><a href="/z/">Z</a>';
    expect(frameOf(reply(html))).toEqual({ before: ['Lead'], after: ['Tail'] });
  });

  it('is undefined without source sections', () => {
    expect(frameOf(reply('<p>Just text</p>'))).toBeUndefined();
  });
});
