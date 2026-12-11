import { isRecord } from './is-record.util';

export function anyRef(value: unknown, test: (ref: string) => boolean): boolean {
  if (Array.isArray(value)) return value.some((v) => anyRef(v, test));

  if (!isRecord(value)) return false;

  return Object.entries(value).some(([k, v]) =>
    k === '$ref' && typeof v === 'string' ? test(v) : anyRef(v, test),
  );
}
