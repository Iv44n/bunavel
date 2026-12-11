/** Cuts a string to `max` characters, noting how many were dropped. */
/**
 * `out[key] = value`, as an own property even for `__proto__` (which assignment would take
 * as setting the prototype, losing the field).
 */
export function put(out: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__')
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  else out[key] = value;
}

export function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…[+${value.length - max} chars]` : value;
}

/** Buffers, typed arrays, ArrayBuffers and DataViews. */
export function isBinary(value: object): value is ArrayBufferView | ArrayBuffer {
  return ArrayBuffer.isView(value) || value instanceof ArrayBuffer;
}

const PREVIEW_BYTES = 32;

/** `[Buffer 1024 bytes: 68656c6c6f…]`: never the whole payload. */
export function summarizeBinary(value: ArrayBufferView | ArrayBuffer): string {
  const bytes =
    value instanceof ArrayBuffer
      ? new Uint8Array(value, 0, Math.min(value.byteLength, PREVIEW_BYTES))
      : new Uint8Array(value.buffer, value.byteOffset, Math.min(value.byteLength, PREVIEW_BYTES));
  const name = (value as object).constructor?.name ?? 'Binary';
  const hex = Buffer.from(bytes).toString('hex');
  const more = value.byteLength > PREVIEW_BYTES ? '…' : '';

  return `[${name} ${value.byteLength} bytes${value.byteLength ? `: ${hex}${more}` : ''}]`;
}
