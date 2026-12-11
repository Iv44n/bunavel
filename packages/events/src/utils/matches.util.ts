/** Segment match: `*` is one segment, `**` any number (including none). */
export function matches(p: readonly string[], n: readonly string[], i: number, j: number): boolean {
  while (i < p.length) {
    const s = p[i]!;

    if (s === '**') {
      while (p[i + 1] === '**') i++;

      if (i === p.length - 1) return true;

      for (let k = j; k <= n.length; k++) if (matches(p, n, i + 1, k)) return true;

      return false;
    }

    if (j >= n.length || (s !== '*' && s !== n[j])) return false;

    i++;
    j++;
  }

  return j === n.length;
}
