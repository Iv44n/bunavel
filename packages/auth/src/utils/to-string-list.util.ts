/**
 * An issuer or audience option as a list, or undefined when not given. Every entry must be a
 * non-empty string and a list must not be empty: either would accept or refuse tokens in ways
 * nobody means (an empty issuer matched a token without `iss`). Throws a TypeError naming `what`.
 * @internal
 */
export function toStringList(
  value: string | readonly string[] | undefined,
  what: string,
): readonly string[] | undefined {
  if (value === undefined) return undefined;

  const list: readonly unknown[] = typeof value === 'string' ? [value] : value;

  if (
    !Array.isArray(list) ||
    list.length === 0 ||
    list.some((v) => typeof v !== 'string' || v === '')
  )
    throw new TypeError(`JWT: ${what} must be a non-empty string or a non-empty list of them`);

  return list as readonly string[];
}
