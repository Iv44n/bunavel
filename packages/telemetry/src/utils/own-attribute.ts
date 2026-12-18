import type { AttributeValue, Attributes } from '@bunavel/core/internal';

/** An attribute the span itself carries (never one inherited from Object.prototype). */
export const ownAttribute = (
  attributes: Readonly<Attributes>,
  key: string,
): AttributeValue | undefined => (Object.hasOwn(attributes, key) ? attributes[key] : undefined);
