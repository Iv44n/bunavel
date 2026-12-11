import type { S3ListObjectsOptions } from 'bun';
import type { StorageListInput } from '../storage.types';
import { normalizePrefix } from './normalize-prefix';

export function listOptions(input: StorageListInput | undefined): S3ListObjectsOptions | undefined {
  const options = typeof input === 'string' ? { prefix: input } : input;

  if (!options) return undefined;

  return {
    ...options,
    ...(options.prefix !== undefined && { prefix: normalizePrefix(options.prefix) }),
    ...(options.startAfter !== undefined && { startAfter: normalizePrefix(options.startAfter) }),
  };
}
