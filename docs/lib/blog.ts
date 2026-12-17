import { createGetUrl, loader } from 'fumadocs-core/source';
import { defineCollections } from 'fumadocs-mdx/macro';
import { pageSchema } from 'fumadocs-core/source/schema';
import { z } from 'zod';

export const blogRoute = '/blog';
export const blogImageRoute = '/og/blog';

const posts = defineCollections({
  type: 'doc',
  dir: 'content/blog',
  schema: pageSchema.extend({
    title: z.string(),
    description: z.string(),
    author: z.string(),
    // `2026-12-16`: the YAML parser may hand it over as a Date or as a string; either becomes a Date
    date: z.union([z.date(), z.iso.date().transform((day) => new Date(`${day}T00:00:00Z`))]),
    // A 1920×1080 image under public/, shown below the byline.
    image: z.object({ src: z.string().startsWith('/'), alt: z.string() }).optional(),
  }),
});

export const blog = loader({
  baseUrl: blogRoute,
  source: posts.toFumadocsSource(),
});

export type BlogPost = ReturnType<typeof blog.getPages>[number];

// Newest first.
export function getPosts(): BlogPost[] {
  return [...blog.getPages()].sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}

export function formatDate(date: Date): string {
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

const getImageUrl = createGetUrl(blogImageRoute);

export function getPostImageUrl(post: { slugs: string[] }) {
  const segments = [...post.slugs, 'image.png'];

  return { segments, url: getImageUrl(segments) };
}
