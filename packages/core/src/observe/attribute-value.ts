import type { AttributeValue } from '../interfaces/observed-call.interface';

/**
 * @internal An attribute value as OpenTelemetry allows it, from whatever a caller passed (the
 * types say AttributeValue; JavaScript callers can pass anything): strings, finite or not
 * numbers and booleans as they are; a BigInt as its decimal text; an array as its string,
 * number and boolean items, as text; `null`, `undefined`, objects, functions and symbols
 * dropped (undefined), so one bad value never fails an export.
 */
export function attributeValue(value: unknown): AttributeValue | undefined {
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'boolean':
      return value;
    case 'bigint':
      return value.toString();
    case 'object':
      if (Array.isArray(value)) {
        const items: string[] = [];

        for (const item of value as unknown[]) {
          const t = typeof item;

          if (t === 'string' || t === 'number' || t === 'boolean') items.push(String(item));
        }

        return items;
      }

      return undefined;
    default:
      return undefined;
  }
}
