// Loaded only through `requirePeer` in ./index.ts, so a missing inngest is reported by name.
export {
  Inngest,
  cron,
  eventType,
  invoke,
  staticSchema,
  referenceFunction,
  serializeError,
  NonRetriableError,
  RetryAfterError,
  StepError,
} from 'inngest';
