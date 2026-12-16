import { notFound } from 'next/navigation';
import { generateOGImage } from 'fumadocs-ui/og';
import { appName } from '@/lib/shared';
import { blog, getPostImageUrl } from '@/lib/blog';

export const revalidate = false;

export async function GET(_req: Request, { params }: RouteContext<'/og/blog/[...slug]'>) {
  const { slug } = await params;
  const post = blog.getPage(slug.slice(0, -1));

  if (!post) notFound();

  return generateOGImage({
    title: post.data.title,
    description: post.data.description,
    site: `${appName} blog`,
  });
}

export function generateStaticParams() {
  return blog.getPages().map((post) => ({ slug: getPostImageUrl(post).segments }));
}
