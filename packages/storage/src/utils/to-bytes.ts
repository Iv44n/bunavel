import type { StorageData } from '../storage.types';

export async function toBytes(data: StorageData): Promise<Uint8Array> {
  if (typeof data === 'string') return new TextEncoder().encode(data);

  if (data instanceof ArrayBuffer || data instanceof SharedArrayBuffer)
    return new Uint8Array(data.slice(0));

  if (ArrayBuffer.isView(data))
    return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));

  return data.bytes();
}
