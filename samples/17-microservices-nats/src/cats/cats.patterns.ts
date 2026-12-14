/**
 * The patterns the cats service answers. Each one is a NATS subject, so they carry a prefix of
 * their own: other apps can share the NATS server. The service's handlers and the HTTP app's
 * client both import them.
 */
export const CatsPatterns = {
  create: 'sample-17.cats.create',
  find: 'sample-17.cats.find',
  list: { cmd: 'sample-17.cats.list' },
  adopted: 'sample-17.cats.adopted',
} as const;
