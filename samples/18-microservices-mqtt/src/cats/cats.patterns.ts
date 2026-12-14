/**
 * The patterns the cats service answers. Each one is an MQTT topic, so they carry a prefix of
 * their own: other apps can share the broker. (An object pattern's topic is its JSON with the
 * keys sorted.) The service's handlers and the HTTP app's client both import them.
 */
export const CatsPatterns = {
  create: 'sample-18/cats/create',
  find: 'sample-18/cats/find',
  list: { cmd: 'sample-18/cats/list' },
  adopted: 'sample-18/cats/adopted',
} as const;
