import { appName, siteUrl } from '@/lib/shared';
import { blogRoute, getPosts } from '@/lib/blog';

// written to a file at build time
export const dynamic = 'force-static';
export const revalidate = false;

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function GET() {
  const items = getPosts()
    .map(
      (post) => `    <item>
      <title>${escape(post.data.title)}</title>
      <link>${siteUrl}${post.url}</link>
      <guid>${siteUrl}${post.url}</guid>
      <description>${escape(post.data.description)}</description>
      <dc:creator>${escape(post.data.author)}</dc:creator>
      <pubDate>${post.data.date.toUTCString()}</pubDate>
    </item>`,
    )
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${appName} blog</title>
    <link>${siteUrl}${blogRoute}</link>
    <description>News, benchmarks and release notes from the bunavel project.</description>
${items}
  </channel>
</rss>
`;

  return new Response(xml, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
}
