/**
 * The patterns the cats service answers. Every message goes through the service's own queue
 * (see `src/config/cats-transport.ts`), and the pattern picks the handler. The service's handlers
 * and the HTTP app's client both import them.
 */
export const CatsPatterns = {
  create: 'cats.create',
  find: 'cats.find',
  list: { cmd: 'cats.list' },
  adopted: 'cats.adopted',
} as const;
