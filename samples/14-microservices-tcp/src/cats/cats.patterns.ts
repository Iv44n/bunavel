/**
 * The patterns the cats service answers. The service's handlers and the HTTP app's client both
 * import them, so the two sides can't drift apart. A pattern is a string or an object.
 */
export const CatsPatterns = {
  create: 'cats.create',
  find: 'cats.find',
  list: { cmd: 'cats.list' },
  adopted: 'cats.adopted',
} as const;
