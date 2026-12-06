import type { S3Options } from 'bun';

/** Drops undefined values, so `endpoint: process.env.UNSET` keeps the shared endpoint instead of wiping it. */
export function defined(options: S3Options): S3Options {
  return Object.fromEntries(
    Object.entries(options).filter(([, v]) => v !== undefined),
  ) as S3Options;
}
