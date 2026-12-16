import { source } from '@/lib/source';
import { createFromSource } from 'fumadocs-core/search/server';

// The whole search index, written as a file at build time. The search dialog downloads it once
// and searches in the browser.
export const dynamic = 'force-static';
export const revalidate = false;
export const { staticGET: GET } = createFromSource(source, {
  // results come back by relevance; without a sort index the file is about a third smaller
  sort: { enabled: false },
});
