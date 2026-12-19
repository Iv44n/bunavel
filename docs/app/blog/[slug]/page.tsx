import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { InlineTOC } from 'fumadocs-ui/components/inline-toc';
import { getMDXComponents } from '@/components/mdx';
import { blog, blogRoute, formatDate, getPostImageUrl } from '@/lib/blog';
import { appName, siteUrl, xHandle } from '@/lib/shared';

export default async function BlogPost(props: PageProps<'/blog/[slug]'>) {
  const { slug } = await props.params;
  const post = blog.getPage([slug]);

  if (!post) notFound();

  const { body: MDX, toc } = await post.data.load();

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12 md:py-16">
      <Link href={blogRoute} className="text-sm text-fd-muted-foreground hover:text-fd-foreground">
        ← Blog
      </Link>
      <h1 className="mt-6 text-3xl font-bold tracking-tight md:text-4xl">{post.data.title}</h1>
      <p className="mt-4 text-lg text-fd-muted-foreground">{post.data.description}</p>
      <p className="mt-6 border-b pb-6 text-sm text-fd-muted-foreground">
        <time dateTime={post.data.date.toISOString().slice(0, 10)}>
          {formatDate(post.data.date)}
        </time>{' '}
        · {post.data.author}
      </p>
      {post.data.card && (
        <img
          src={getPostImageUrl(post).url}
          alt=""
          width={1200}
          height={630}
          className="mt-8 h-auto w-full rounded-xl border"
        />
      )}
      {toc.length > 0 && <InlineTOC items={toc} className="mt-8" />}
      <article className="prose mt-8 min-w-0">
        <MDX components={getMDXComponents()} />
      </article>
    </main>
  );
}

export function generateStaticParams() {
  return blog.getPages().map((post) => ({ slug: post.slugs[0]! }));
}

export async function generateMetadata(props: PageProps<'/blog/[slug]'>): Promise<Metadata> {
  const { slug } = await props.params;
  const post = blog.getPage([slug]);

  if (!post) notFound();

  return {
    title: post.data.title,
    description: post.data.description,
    authors: [{ name: post.data.author }],
    alternates: { canonical: post.url },
    openGraph: {
      siteName: appName,
      type: 'article',
      url: `${siteUrl}${post.url}`,
      publishedTime: post.data.date.toISOString(),
      images: `${siteUrl}${getPostImageUrl(post).url}`,
    },
    // A page's twitter replaces the root layout's, so it repeats the account.
    twitter: {
      card: 'summary_large_image',
      site: `@${xHandle}`,
      images: `${siteUrl}${getPostImageUrl(post).url}`,
    },
  };
}
