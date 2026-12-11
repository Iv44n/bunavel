/** RFC 5952: hex without leading zeros, the longest run (2+) of zero groups as '::'. */
export function formatIpv6(groups: number[]): string {
  let best = -1;
  let bestLen = 1;

  for (let i = 0; i < 8;) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }

    let j = i;

    while (j < 8 && groups[j] === 0) j++;

    if (j - i > bestLen) {
      best = i;
      bestLen = j - i;
    }

    i = j;
  }

  const hex = groups.map((g) => g.toString(16));

  if (best === -1) return hex.join(':');

  return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLen).join(':')}`;
}
