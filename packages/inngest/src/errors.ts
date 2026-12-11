import type { StandardSchemaV1 } from 'inngest';

/**
 * `send()` refused an event whose data doesn't match its schema; nothing was sent. `issues`
 * are the schema's (Standard Schema: `{ message, path }`), so `validationErrors()` from
 * `bunavel` maps this error to a 400 with them, like any schema error thrown in a handler.
 */
export class InngestEventValidationError extends Error {
  override readonly name = 'InngestEventValidationError';

  constructor(
    /** The event's name. */
    readonly eventName: string,
    readonly issues: readonly StandardSchemaV1.Issue[],
  ) {
    super(
      `Invalid data for Inngest event "${eventName}": ${issues
        .map((i) => {
          const path = (i.path ?? [])
            .map((p) => String(typeof p === 'object' && p !== null ? p.key : p))
            .join('.');

          return path ? `${path}: ${i.message}` : i.message;
        })
        .join(', ')}`,
    );
  }
}
