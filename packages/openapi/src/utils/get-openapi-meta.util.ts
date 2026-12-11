import { readMeta } from '@bunavel/core/internal';
import type { OpenApiEntry } from '../interfaces/openapi-meta.interface';
import { OPENAPI } from '../openapi.constants';

/** @internal Declarations for one route: class-level first, then the method's own. */
export function getOpenApiMeta(target: Function, key: string): OpenApiEntry[] {
  const all = readMeta<OpenApiEntry[]>(target, OPENAPI) ?? [];

  return [
    ...all.filter((e) => e.key === undefined),
    ...all.filter((e) => e.key !== undefined && String(e.key) === key),
  ];
}
