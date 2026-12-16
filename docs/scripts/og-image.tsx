// Writes the site-wide Open Graph card to public/og.png. Run `bun run og` from docs/ after changing
// lib/og.tsx or this card's text.
import { renderOgImage } from '@/lib/og';

const image = await renderOgImage({
  title: 'Structure your Bun app without slowing it down',
  description: 'Controllers, modules and dependency injection, built on Bun’s own primitives.',
  stat: '1,979 req/s against Laravel Rust’s 1,452',
  footnote: 'on Laravel Cloud, same setup as Laravel’s benchmark',
});

const out = new URL('../public/og.png', import.meta.url);

await Bun.write(out, await image.arrayBuffer());
console.log(`wrote ${out.pathname}`);
