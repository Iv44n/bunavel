import { currentCall } from '@bunavel/core/internal';

/** The caller's signal and, unless opted out, the current call's: what ends the whole request. */
export function outerSignal(
  signal: AbortSignal | undefined,
  cancelWithCall: boolean,
): AbortSignal | undefined {
  const call = cancelWithCall ? currentCall()?.signal : undefined;

  if (signal && call && signal !== call) return AbortSignal.any([signal, call]);

  return signal ?? call;
}
