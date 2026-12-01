import { normalize } from './catalog.ts';

/**
 * Canonical subject IDs and every phrase that names each one. Aliases collapse
 * to the ID before a reference ("this", "it", "das") is resolved, so "the ERP"
 * and "Abacus" are one subject and a clause naming either is about it.
 */
const SUBJECT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  abacus: [
    'abacus',
    'erp',
    'beleg',
    'belege',
    'belegen',
    'belegverarbeitung',
    'belegworkflow',
    'accounts receivable',
    'accounts payable',
    'receivables',
    'payables',
    'debitoren',
    'kreditoren',
  ],
  carini: ['carini', 'sharepoint', 'diplomarbeit', 'diploma project'],
  coilwatch: ['coilwatch'],
  hearthcoil: ['hearthcoil'],
  tutto: ['tutto'],
  myspeed: ['myspeed'],
  stadler: ['stadler'],
  spotifytracker: ['spotifytracker', 'spotify tracker'],
};

const phrases = Object.entries(SUBJECT_ALIASES).map(
  ([id, names]) => [id, names.map(normalize)] as const,
);

const names = (terms: string, subject: readonly string[]) => {
  const haystack = ' ' + terms + ' ';
  return subject.some((name) => haystack.includes(' ' + name + ' '));
};

/** The canonical IDs of the subjects a normalized text names. */
export function canonicalSubjects(terms: string) {
  return phrases
    .filter(([, aliases]) => names(terms, aliases))
    .map(([id]) => id);
}

/**
 * The text with each named subject's canonical name added, so a topic list
 * written for "abacus" also matches a clause that only says "ERP" or "Beleg".
 */
export function withCanonicalNames(terms: string) {
  const missing = canonicalSubjects(terms).filter((id) => !names(terms, [id]));
  return missing.length ? terms + ' ' + missing.join(' ') : terms;
}
