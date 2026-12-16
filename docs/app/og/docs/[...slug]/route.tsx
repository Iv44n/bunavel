import { source } from '@/lib/source';
import { notFound } from 'next/navigation';
import { docsRoute, getPageImageUrl } from '@/lib/shared';
import { renderOgImage } from '@/lib/og';

// Every card is rendered at build time.
export const dynamic = 'force-static';
export const dynamicParams = false;

/** The name of the sidebar category a page sits in, such as "HTTP". */
function sectionOf(slugs: string[]): string | undefined {
  if (slugs.length < 2) return undefined;

  const prefix = `${docsRoute}/${slugs[0]}/`;
  const folder = source.getPageTree().children.find((node) => {
    if (node.type !== 'folder') return false;

    const first = node.index ?? node.children.find((child) => child.type === 'page');

    return first?.type === 'page' && first.url.startsWith(prefix);
  });

  return typeof folder?.name === 'string' ? folder.name : undefined;
}

export async function GET(_req: Request, { params }: RouteContext<'/og/docs/[...slug]'>) {
  const { slug } = await params;
  const page = source.getPage(slug.slice(0, -1));

  if (!page) notFound();

  const section = sectionOf(page.slugs);

  return renderOgImage({
    title: page.data.title,
    description: page.data.description,
    eyebrow: section ? `Docs · ${section}` : 'Docs',
  });
}

export function generateStaticParams() {
  return source.getPages().map((page) => ({
    lang: page.locale,
    slug: getPageImageUrl(page).segments,
  }));
}
