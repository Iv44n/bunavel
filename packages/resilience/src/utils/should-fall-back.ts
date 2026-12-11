import { currentCall } from '@bunavel/core/internal';

/** @internal Fallbacks don't cover client errors or the caller's (or its call's) abort. */
export function shouldFallBack(
  error: unknown,
  handleIf: ((error: unknown) => boolean) | undefined,
  parent: AbortSignal | undefined,
): boolean {
  // Nobody waits for a fallback once the call this runs in was aborted.
  if (parent?.aborted || currentCall()?.aborted) return false;

  if (handleIf) return handleIf(error);

  const s =
    typeof error === 'object' && error !== null
      ? ((error as { status?: unknown }).status ?? (error as { statusCode?: unknown }).statusCode)
      : undefined;

  return !(typeof s === 'number' && s >= 400 && s < 500 && s !== 408 && s !== 429);
}
