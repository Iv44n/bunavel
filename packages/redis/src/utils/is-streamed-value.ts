/** A handler's value that answers with a stream or a file: sent as it is, never cached. */
export function isStreamedValue(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;

  if (value instanceof ReadableStream || value instanceof Blob) return true;

  return Symbol.asyncIterator in value;
}
