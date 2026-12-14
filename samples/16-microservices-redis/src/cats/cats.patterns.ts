/**
 * The patterns the cats service answers. Each one is a Redis channel (replies come on
 * `<channel>.reply`), so they carry a prefix of their own: other apps can share the Redis.
 * The service's handlers and the HTTP app's client both import them.
 */
export const CatsPatterns = {
  create: 'sample-16.cats.create',
  find: 'sample-16.cats.find',
  list: { cmd: 'sample-16.cats.list' },
  adopted: 'sample-16.cats.adopted',
} as const;
