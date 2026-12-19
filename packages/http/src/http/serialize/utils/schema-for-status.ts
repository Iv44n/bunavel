import type { StandardSchemaV1 } from '@bunavel/core';
import type { ResponseSchema } from '../interfaces/response-schemas.interface';
import { isResponseSchema } from './is-response-schema';

/** 2xx statuses that carry no body, so a single schema never applies to them. */
const BODILESS = new Set([204, 205]);

/** A status code key: 100 to 599. */
const STATUS_KEY = /^[1-5]\d\d$/;

/**
 * The lookup a route compiles once: the schema for a response status and value, or undefined
 * when none applies. A single schema covers 2xx statuses with a body, and skips a null or
 * undefined value (an empty response) at any of them; a map covers the statuses it names.
 * Throws at boot, prefixed with `where`, for a map keyed by anything but a status code.
 */
export function schemaForStatus(
  spec: ResponseSchema,
  where: string,
): (status: number, value: unknown) => StandardSchemaV1 | undefined {
  if (isResponseSchema(spec)) {
    return (status, value) =>
      status >= 200 &&
      status < 300 &&
      !BODILESS.has(status) &&
      value !== undefined &&
      value !== null
        ? spec
        : undefined;
  }

  const map = new Map<number, StandardSchemaV1>();

  for (const [code, schema] of Object.entries(spec)) {
    if (!STATUS_KEY.test(code))
      throw new Error(
        `${where}: response schemas are keyed by status code (100-599), got '${code}'`,
      );

    if (schema) map.set(Number(code), schema);
  }

  return (status) => map.get(status);
}
