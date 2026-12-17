import { notFound } from 'next/navigation';
import { blog, getPostImageUrl } from '@/lib/blog';
import { renderOgImage } from '@/lib/og';

// Every card is rendered at build time.
export const dynamic = 'force-static';
export const dynamicParams = false;

export async function GET(_req: Request, { params }: RouteContext<'/og/blog/[...slug]'>) {
  const { slug } = await params;
  const post = blog.getPage(slug.slice(0, -1));

  if (!post) notFound();

  const { card } = post.data;

  return renderOgImage({
    title: card?.title ?? post.data.title,
    description: post.data.description,
    eyebrow: 'Blog',
    figures: card?.figures,
    footnote: card?.footnote,
  });
}

export function generateStaticParams() {
  return blog.getPages().map((post) => ({ slug: getPostImageUrl(post).segments }));
}
