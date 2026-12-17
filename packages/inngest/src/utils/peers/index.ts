import { requirePeer } from '@bunavel/core/internal';
import type * as InngestSdk from 'inngest';

/*
 * The inngest SDK, loaded as this package loads, so an app without it fails at startup naming
 * the fix. inngest has a separate CommonJS build; the modules required here import it, so this
 * is the ESM build the app's own imports (and `inngest/connect`) get, and an error class the app
 * throws is the one the SDK checks for. Each class below is exported as a value and a type.
 */

const feature = 'bunavel/inngest';

export const {
  Inngest: SdkInngest,
  cron,
  eventType,
  invoke,
  staticSchema,
  referenceFunction,
  serializeError,
  NonRetriableError,
  RetryAfterError,
  StepError,
} = requirePeer(
  { feature, specifier: 'inngest' },
  () => require('./inngest') as typeof import('./inngest'),
);

export const { serve } = requirePeer(
  { feature, specifier: 'inngest/bun', install: ['inngest'] },
  () => require('./inngest-bun') as typeof import('./inngest-bun'),
);

export type SdkInngest = InngestSdk.Inngest;
export type NonRetriableError = InngestSdk.NonRetriableError;
export type RetryAfterError = InngestSdk.RetryAfterError;
export type StepError = InngestSdk.StepError;
