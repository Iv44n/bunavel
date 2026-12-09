import type { TextCodec } from '../interfaces/codec.interface';

/** The default codec: JSON text, as `JSON.stringify` and `JSON.parse` write and read it. */
export const jsonCodec: TextCodec = Object.freeze({
  name: 'json',
  contentType: 'application/json',
  binary: false as const,
  encode: (value: unknown): string => JSON.stringify(value),
  decode: (data: string): unknown => JSON.parse(data),
});
