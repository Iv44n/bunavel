import { serializeError, StepError } from '../utils/peers';

export const FAILED = Symbol('bunavel:inngest-test-failed');
export interface Failed {
  [FAILED]: unknown;
}

function isFailed(value: unknown): value is Failed {
  return typeof value === 'object' && value !== null && FAILED in value;
}

export function unwrap(sid: string, value: unknown): unknown {
  if (isFailed(value)) throw new StepError(sid, serializeError(value[FAILED]));

  return value;
}
