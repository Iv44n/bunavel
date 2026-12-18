import type { AttributeValue } from '@bunavel/core/internal';
import type { SpanData } from '../interfaces/span-data.interface';
import type { ResolvedCollapse } from '../interfaces/span-collapse.interface';
import { ownAttribute } from './own-attribute';

/** Key text kept whole up to this length; past it, the start and a hash of the whole. */
const KEY_VALUE_MAX = 256;

function text(value: AttributeValue): string {
  const t = Array.isArray(value) ? JSON.stringify(value) : `${typeof value}:${String(value)}`;

  return t.length > KEY_VALUE_MAX ? `${t.slice(0, KEY_VALUE_MAX)}#${Bun.hash(t).toString(36)}` : t;
}

/**
 * What makes two sibling spans the same: name, kind and every key attribute they carry (see
 * ResolvedCollapse.keyNames). Undefined unless one identifying entry of `keyAttributes` is
 * complete (a group: all of it): the name and the system alone are too loose.
 */
export function collapseKey(span: SpanData, options: ResolvedCollapse): string | undefined {
  const identified = options.keyAttributes.some((entry) =>
    typeof entry === 'string'
      ? ownAttribute(span.attributes, entry) !== undefined
      : entry.every((name) => ownAttribute(span.attributes, name) !== undefined),
  );

  if (!identified) return undefined;

  let key = `${span.kind}\u0000${span.name}`;

  for (const name of options.keyNames) {
    const value = ownAttribute(span.attributes, name);

    if (value !== undefined) key += `\u0000${name}=${text(value)}`;
  }

  return key;
}
