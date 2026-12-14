/**
 * The patterns the cats service answers. Each one is a Kafka topic (replies go to
 * `<topic>.reply`), so they are plain strings of topic characters, with a prefix of their own:
 * other apps can share the cluster. The service's handlers and the HTTP app's client both
 * import them.
 */
export const CatsPatterns = {
  create: 'sample-19.cats.create',
  find: 'sample-19.cats.find',
  list: 'sample-19.cats.list',
  adopted: 'sample-19.cats.adopted',
} as const;
