import type { GraphQLError } from 'graphql';

/**
 * Whether a GraphQL error is the abort a closing socket caused: its original error (graphql
 * 16) or cause (graphql 17) is the signal's reason, or an AbortError.
 */
export function isAbort(error: GraphQLError, signal: AbortSignal): boolean {
  const source = error.originalError ?? (error as { cause?: unknown }).cause;

  return source === signal.reason || (source instanceof Error && source.name === 'AbortError');
}
