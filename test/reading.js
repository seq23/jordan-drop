// How hard is a page to read? Flesch-Kincaid gives a US school grade. This only ever warns.
import { fleschKincaid } from 'flesch-kincaid';
import { syllable } from 'syllable';

export const LIMIT = 6.5;

// The words a person reads. A heading, list line or button counts as its own sentence.
export function textOf(page) {
  return page
    .replace(/<(script|style|svg|head|nav)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|li|h[1-6]|button|label|summary|div|td|th|option|a)>|<br\s*\/?>/gi, '.\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&[a-z#0-9]+;/gi, ' ');
}

export function sentencesOf(text) {
  return text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => /[A-Za-z]{2}/.test(s));
}

const wordsOf = (s) => s.match(/[A-Za-z][A-Za-z'’-]*/g) || [];

export function grade(sentences) {
  const words = sentences.flatMap(wordsOf);
  if (!words.length) return { grade: 0, words: 0 };
  const syllables = words.reduce((n, w) => n + syllable(w), 0);
  return { grade: fleschKincaid({ sentence: sentences.length, word: words.length, syllable: syllables }), words: words.length };
}

// One warning line for a page that reads above the limit, with its three hardest sentences. Never fails a run.
export function warnIfHard(name, page, warn = console.warn) {
  const sentences = sentencesOf(textOf(page));
  const score = grade(sentences);
  if (score.grade > LIMIT) {
    const worst = sentences.filter((s) => wordsOf(s).length > 3).sort((a, b) => grade([b]).grade - grade([a]).grade).slice(0, 3);
    warn(`READING ${name}: grade ${score.grade.toFixed(1)} (aim ${LIMIT}). Hardest: ${worst.join(' / ')}`);
  }
  return score;
}
