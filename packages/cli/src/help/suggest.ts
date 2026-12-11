/**
 * "Did you mean" suggestions, after commander's `suggestSimilar`: the optimal string alignment
 * distance (Damerau-Levenshtein where an adjacent swap costs 1), keeping candidates that are more
 * than 40% similar and within 2 edits, tightened for short words: one edit per three letters typed
 * (at least one), and a single edit for candidates of three letters or fewer. So `genrate` finds
 * `generate`, while `test` gets neither `task` nor `res`, and `model` doesn't get `module`.
 * Input that starts exactly one candidate (`--dry`) suggests that candidate.
 */

const MAX_DISTANCE = 2;
const MIN_SIMILARITY = 0.4;

/** The most edits allowed between what was typed and a candidate. */
const allowedEdits = (typed: string, candidate: string) =>
  candidate.length <= 3 ? 1 : Math.min(MAX_DISTANCE, Math.max(1, Math.floor(typed.length / 3)));

/** Edits (insert, delete, substitute, swap two adjacent characters) to turn `a` into `b`. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_row, i) =>
    Array.from({ length: b.length + 1 }, (_cell, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);

      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        best = Math.min(best, d[i - 2]![j - 2]! + 1);

      d[i]![j] = best;
    }
  }

  return d[a.length]![b.length]!;
}

/**
 * The closest candidates to `word` (several on a tie, sorted), or none. Options are compared
 * without their leading dashes, case-insensitively; one-letter candidates never match.
 */
export function suggestSimilar(word: string, candidates: Iterable<string>): string[] {
  const strip = (s: string) => s.replace(/^-+/, '').toLowerCase();
  const target = strip(word);

  if (!target) return [];

  const unique = [...new Set(candidates)].filter((c) => strip(c).length > 1);
  const prefixed = unique.filter((c) => strip(c).startsWith(target) && strip(c) !== target);

  if (target.length >= 2 && prefixed.length === 1) return prefixed;

  let best = Infinity;
  let similar: string[] = [];

  for (const candidate of unique) {
    const plain = strip(candidate);
    const distance = editDistance(target, plain);
    const length = Math.max(target.length, plain.length);

    if (distance > allowedEdits(target, plain)) continue;

    if ((length - distance) / length <= MIN_SIMILARITY) continue;

    if (distance < best) {
      best = distance;
      similar = [candidate];
    } else if (distance === best) similar.push(candidate);
  }

  return similar.sort((a, b) => a.localeCompare(b));
}

/**
 * ` Did you mean "generate"?` (or `--watch` unquoted, for options), or '' when nothing is close.
 */
export function didYouMean(word: string, candidates: Iterable<string>): string {
  const similar = suggestSimilar(word, candidates);
  const show = (s: string) => (s.startsWith('-') ? s : `"${s}"`);

  if (similar.length === 0) return '';

  if (similar.length === 1) return ` Did you mean ${show(similar[0]!)}?`;

  return ` Did you mean one of ${similar.map(show).join(', ')}?`;
}
