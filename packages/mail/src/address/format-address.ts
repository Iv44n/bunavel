import type { Address } from '../interfaces/address.interface';

const NEEDS_QUOTES = /[()<>[\]:;@\\,."]/;

/**
 * `Name <address>` (quoted when the name has specials such as `,` or `.`), or the bare
 * address. Providers encode non-ASCII names themselves.
 */
export function formatAddress(a: Address): string {
  if (!a.name) return a.address;

  const name = NEEDS_QUOTES.test(a.name) ? `"${a.name.replace(/(["\\])/g, '\\$1')}"` : a.name;

  return `${name} <${a.address}>`;
}
