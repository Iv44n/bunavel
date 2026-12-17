import Link from 'next/link';
import type { Metadata } from 'next';
import { blogRoute, formatDate, getPosts } from '@/lib/blog';

export const metadata: Metadata = {
  title: 'Blog',
  description: 'News, benchmarks and release notes from the bunavel project.',
  alternates: {
    canonical: blogRoute,
    types: { 'application/rss+xml': `${blogRoute}/rss.xml` },
  },
};

export default function BlogIndex() {
  const posts = getPosts();

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12 md:py-16">
      <h1 className="text-3xl font-bold tracking-tight md:text-4xl">Blog</h1>
      <p className="mt-3 text-fd-muted-foreground">
        News, benchmarks and release notes from the bunavel project.{' '}
        <a href={`${blogRoute}/rss.xml`} className="underline underline-offset-4">
          RSS
        </a>
      </p>
      <ol className="mt-10 flex flex-col gap-4">
        {posts.map((post) => (
          <li key={post.url}>
            <Link
              href={post.url}
              className="block rounded-xl border bg-fd-card p-5 transition-colors hover:bg-fd-accent"
            >
              {post.data.image && (
                <img
                  src={post.data.image.src}
                  alt=""
                  width={1920}
                  height={1080}
                  loading="lazy"
                  decoding="async"
                  className="mb-5 h-auto w-full rounded-lg border"
                />
              )}
              <p className="text-sm text-fd-muted-foreground">
                <time dateTime={post.data.date.toISOString().slice(0, 10)}>
                  {formatDate(post.data.date)}
                </time>{' '}
                · {post.data.author}
              </p>
              <h2 className="mt-2 text-xl font-semibold">{post.data.title}</h2>
              <p className="mt-2 text-fd-muted-foreground">{post.data.description}</p>
            </Link>
          </li>
        ))}
      </ol>
    </main>
  );
}
