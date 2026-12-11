import type { StandardSchemaV1 } from '@bunavel/core';

/** The schema's output for `data`, or the issues' messages. */
export async function validate(
  schema: StandardSchemaV1,
  data: unknown,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; message: string }> {
  let result = schema['~standard'].validate(data);

  if (result instanceof Promise) result = await result;

  if (result.issues) {
    const message = result.issues
      .map((i) => {
        const path = (i.path ?? [])
          .map((p) => (typeof p === 'object' && p !== null ? String(p.key) : String(p)))
          .join('.');

        return path ? `${path}: ${i.message}` : i.message;
      })
      .join('; ');

    return { ok: false, message };
  }

  return { ok: true, value: result.value as Record<string, unknown> };
}
