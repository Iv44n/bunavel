import { requirePeer } from '@bunavel/core/internal';
import type * as InngestTest from '@inngest/test';

/**
 * `@inngest/test`, loaded as the testing entry loads, so a test suite without it fails at the
 * import naming the fix.
 */
export const { InngestTestEngine, mockCtx } = requirePeer(
  { feature: 'bunavel/inngest/testing', specifier: '@inngest/test', dev: true },
  () => require('./inngest-test') as typeof import('./inngest-test'),
);

export type InngestTestEngine = InngestTest.InngestTestEngine;
