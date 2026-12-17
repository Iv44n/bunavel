import { requirePeer } from '@bunavel/core/internal';

/** mongoose, loaded as this package loads, so an app without it fails at startup naming the fix. */
export const { default: mongoose } = requirePeer(
  { feature: 'bunavel/mongoose', specifier: 'mongoose' },
  () => require('./mongoose') as typeof import('./mongoose'),
);
