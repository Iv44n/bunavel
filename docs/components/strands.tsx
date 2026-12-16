// The field of thin lines behind the hero and the footer: 36 strands that sweep in from below and wind
// into a loose coil. They are computed once, on the server, in a 1440×1000 view box.

// About 90 points a turn, in whole units with relative moves: smooth at 1520px wide, small in HTML.
function strand(s: number, from: number, to: number): string {
  let d = '';
  let px = 0;
  let py = 0;
  const n = Math.ceil((to - from) * 90);

  for (let i = 0; i <= n; i++) {
    const u = from + ((to - from) * i) / n;
    const v = Math.max(u, 0);
    const f = Math.PI * (u + 0.5) - 0.3;
    const r =
      1 -
      0.3 * (v < 0.3 ? (v * v) / 0.6 : v - 0.15) +
      0.26 * (s * Math.cos(f) + 0.5 * (s * s * 1.5 - 0.5) * Math.sin(f));
    const a = 2 * Math.PI * v;
    const x = Math.round(690 - 545 * r * Math.cos(a));
    const y = Math.round(530 + (u < 0 ? 440 * 2 * Math.PI * u : 440 * r * Math.sin(a)));

    if (i === 0) d += `M${x} ${y}`;
    else if (x !== px || y !== py) d += `l${x - px}${y - py < 0 ? '' : ' '}${y - py}`;

    px = x;
    py = y;
  }

  return d;
}

const offsets = Array.from({ length: 36 }, (_, i) => (2 * i) / 35 - 1);
const bodies = offsets.map((s) => strand(s, -0.4, 0.86));
const tails = offsets.map((s) => strand(s, 0.86, 1.1));

/** Four color groups of nine strands each. */
const group = (list: string[]) => [0, 1, 2, 3].map((g) => list.slice(g * 9, g * 9 + 9).join(''));

export const strandBodies = group(bodies);
export const strandTails = group(tails);
/** Three single strands that carry a moving dot in the hero. */
export const rideStrands = [
  { d: bodies[4], color: 'var(--h-s0)', dur: '7s', begin: '0s' },
  { d: bodies[14], color: 'var(--h-s1)', dur: '9s', begin: '-3s' },
  { d: bodies[32], color: 'var(--h-s3)', dur: '8s', begin: '-5s' },
];

export const strandColors = ['var(--h-s0)', 'var(--h-s1)', 'var(--h-s2)', 'var(--h-s3)'];

/** The gradient mask that fades the strand ends out. `id` must be unique on the page. */
export function TailMask({ id }: { id: string }) {
  return (
    <>
      <linearGradient
        id={`${id}-g`}
        gradientUnits="userSpaceOnUse"
        x1="260"
        y1="470"
        x2="350"
        y2="690"
      >
        <stop offset="0" stopColor="#fff" />
        <stop offset="1" stopColor="#000" />
      </linearGradient>
      <mask id={id} maskUnits="userSpaceOnUse" x="-200" y="0" width="1840" height="1000">
        <rect x="-200" y="0" width="1840" height="1000" fill={`url(#${id}-g)`} />
      </mask>
    </>
  );
}

const ids = { body: 'bv-strand-body', tail: 'bv-strand-tail' };

/**
 * The strand paths, defined once per page inside the hero's `<defs>`. Other SVGs on the page
 * (the footer) draw them with `<use>`, so the path data is sent only once.
 */
export function StrandDefs() {
  return (
    <>
      {strandBodies.map((d, i) => (
        <path key={`b${i}`} id={`${ids.body}-${i}`} d={d} />
      ))}
      {strandTails.map((d, i) => (
        <path key={`t${i}`} id={`${ids.tail}-${i}`} d={d} />
      ))}
    </>
  );
}

/** Draws the four color groups of the strand bodies or tails. Needs `StrandDefs` on the page. */
export function StrandGroups({ part, width = 1.15 }: { part: 'body' | 'tail'; width?: number }) {
  return (
    <g fill="none" strokeWidth={width}>
      {strandColors.map((color, i) => (
        <use key={i} href={`#${ids[part]}-${i}`} style={{ stroke: color }} />
      ))}
    </g>
  );
}
