import { ImageResponse } from 'next/og';
import { markPath, wordmarkPath } from '@/components/logo';
import { strandBodies, strandTails } from '@/components/strands';

// Open Graph cards in the homepage's brand: the footer's dark panel, its strand field and the coil
// logo. Rendered at build time, for the site-wide card (scripts/og-image.tsx) and for every docs page.

export const ogSize = { width: 1200, height: 630 };

const ink = '#211A2B';
const paper = '#F5F2FA';
const muted = '#BDB3CB';
const accent = '#FF8A33';
const strandColors = ['#6FB4EC', '#FF9A55', '#9CD063', '#F0789A'];

const svg = (body: string, viewBox: string) =>
  `data:image/svg+xml;base64,${Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`,
  ).toString('base64')}`;

const stroke = (color: string, width: number) =>
  `fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"`;

const wordmark = svg(`<path d="${wordmarkPath}" ${stroke(paper, 11)}/>`, '5 1 463 98');
const mark = svg(`<path d="${markPath}" ${stroke(accent, 11)}/>`, '4 1 84 98');

const field = svg(
  `<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="260" y1="470" x2="350" y2="690"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient><mask id="m" maskUnits="userSpaceOnUse" x="-200" y="0" width="1840" height="1000"><rect x="-200" y="0" width="1840" height="1000" fill="url(#g)"/></mask></defs>` +
    strandBodies.map((d, i) => `<path d="${d}" ${stroke(strandColors[i], 1.6)}/>`).join('') +
    `<g mask="url(#m)">${strandTails
      .map((d, i) => `<path d="${d}" ${stroke(strandColors[i], 1.6)}/>`)
      .join('')}</g>`,
  '0 0 1440 1000',
);

let fonts: Promise<{ name: string; data: ArrayBuffer; weight: 400 | 500 }[]> | undefined;

/** Inter 400 and 500 as TTF, fetched once per build from Google Fonts. */
function loadFonts() {
  fonts ??= (async () => {
    const css = await fetch('https://fonts.googleapis.com/css2?family=Inter:wght@400;500').then(
      (res) => res.text(),
    );
    const urls = [...css.matchAll(/src: url\((.+?)\) format\('truetype'\)/g)].map((m) => m[1]);

    if (urls.length < 2) throw new Error('Could not load Inter for the Open Graph images');

    const [regular, medium] = await Promise.all(
      urls.slice(0, 2).map((url) => fetch(url).then((res) => res.arrayBuffer())),
    );

    return [
      { name: 'Inter', data: regular, weight: 400 as const },
      { name: 'Inter', data: medium, weight: 500 as const },
    ];
  })();

  return fonts;
}

export interface OgCard {
  title: string;
  /** A short line under the title. */
  description?: string;
  /** Shown above the title in the accent color, such as "Docs · HTTP". */
  eyebrow?: string;
  /** A figure at the bottom of the card, in the text color, followed by `footnote`. */
  stat?: string;
  /** A muted line at the bottom of the card. */
  footnote?: string;
  /** Up to three large figures in place of the description, such as `+35%` over a short label. */
  figures?: { value: string; label: string }[];
}

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, text.lastIndexOf(' ', max - 1))}…`;

export async function renderOgImage({
  title,
  description,
  eyebrow,
  stat,
  footnote,
  figures,
}: OgCard) {
  // Three title sizes, so long post titles stay within three lines and leave room for two lines
  // of description.
  // A step smaller with figures, which take the description's place and more height.
  const size = title.length > 64 ? 48 : title.length > 48 || figures?.length ? 58 : 72;

  title = clip(title, 105);
  description &&= clip(description, title.length > 64 ? 100 : 150);

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        position: 'relative',
        background: ink,
        color: paper,
        fontFamily: 'Inter',
      }}
    >
      <img
        src={field}
        width={1080}
        height={750}
        style={{ position: 'absolute', left: 640, top: -250, opacity: 0.5 }}
        alt=""
      />
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          width: '100%',
          padding: '64px 72px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 22 }}>
          <img src={mark} width={46} height={54} alt="" />
          <img src={wordmark} width={208} height={44} alt="" />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 840 }}>
          {eyebrow && <div style={{ fontSize: 28, fontWeight: 500, color: accent }}>{eyebrow}</div>}
          <div
            style={{
              fontSize: size,
              lineHeight: 1.08,
              letterSpacing: '-0.035em',
              fontWeight: 400,
            }}
          >
            {title}
          </div>
          {figures?.length ? (
            <div style={{ display: 'flex', gap: 64, marginTop: 18 }}>
              {figures.slice(0, 3).map((figure, i) => (
                <div
                  key={figure.label}
                  style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                >
                  <div
                    style={{
                      fontSize: 96,
                      lineHeight: 1,
                      letterSpacing: '-0.04em',
                      fontWeight: 500,
                      color: i === 0 ? accent : paper,
                    }}
                  >
                    {figure.value}
                  </div>
                  <div style={{ fontSize: 24, color: muted }}>{figure.label}</div>
                </div>
              ))}
            </div>
          ) : (
            description && (
              <div style={{ fontSize: 26, lineHeight: 1.4, color: muted, maxWidth: 720 }}>
                {description}
              </div>
            )
          )}
        </div>
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 23, minHeight: 30 }}
        >
          {stat && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontWeight: 500 }}>
              <div style={{ width: 12, height: 12, borderRadius: 6, background: accent }} />
              {stat}
            </div>
          )}
          {footnote && (
            <div style={{ color: muted, fontSize: 21, paddingLeft: stat ? 26 : 0 }}>{footnote}</div>
          )}
        </div>
      </div>
    </div>,
    { ...ogSize, fonts: await loadFonts() },
  );
}
