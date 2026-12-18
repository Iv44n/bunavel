import type { Address, AddressIssue } from '../interfaces/address.interface';
import { describe } from '../utils/describe';
import { unsafeHeaderValue } from '../utils/unsafe-header-value';

// Deliberately loose (local@domain, nothing that would break a header): providers do the
// real check, and RFC 5322 allows far more than a regex should try to.
const ADDRESS = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+$/;
// Run on trimmed input. No `\s*` next to the unquoted name: the two would share every
// space between them and backtrack polynomially; the name is trimmed afterwards instead.
const NAMED = /^(?:"((?:[^"\\]|\\.)*)"\s*|([^<>"]*))<([^<>]*)>$/;

/**
 * Parse one address. Returns the issue rather than throwing, so the caller can collect
 * every issue of a message before failing.
 */
export function parseAddress(input: unknown, field: string): Address | AddressIssue {
  let name: string | undefined;
  let address: string;

  if (typeof input === 'string') {
    const unsafe = unsafeHeaderValue(input);

    if (unsafe) return { issue: `${field}: ${JSON.stringify(input)} ${unsafe}` };

    const named = NAMED.exec(input.trim());

    if (named) {
      // Unquoted, `a@x.dev, Bob <b@y.dev>` would read as one recipient named "a@x.dev, Bob".
      if (named[1] === undefined && /[,;@]/.test(named[2] ?? ''))
        return {
          issue:
            `${field}: ${JSON.stringify(input)}: a display name with , ; or @ must be quoted ` +
            '("Name, Inc." <a@x.dev>); pass several addresses as an array',
        };

      name = (named[1] === undefined ? named[2] : named[1].replace(/\\(.)/g, '$1'))?.trim();
      address = named[3]!.trim();
    } else {
      address = input.trim();
    }
  } else if (typeof input === 'object' && input !== null && 'address' in input) {
    const obj = input as { name?: unknown; address: unknown };

    if (typeof obj.address !== 'string') return { issue: `${field}: address must be a string` };

    if (obj.name !== undefined && typeof obj.name !== 'string')
      return { issue: `${field}: name must be a string` };

    address = obj.address.trim();
    name = obj.name?.trim();
    const unsafe = unsafeHeaderValue(obj.address) ?? (obj.name && unsafeHeaderValue(obj.name));

    if (unsafe) return { issue: `${field}: ${JSON.stringify(obj)} ${unsafe}` };
  } else {
    return {
      issue: `${field}: expected an address string or { name?, address }, got ${describe(input)}`,
    };
  }

  if (address === '') return { issue: `${field}: empty address` };

  if (!ADDRESS.test(address)) {
    const hint = /[,;]/.test(address) ? ' (pass several addresses as an array)' : '';

    return { issue: `${field}: ${JSON.stringify(address)} is not an email address${hint}` };
  }

  return name ? { name, address } : { address };
}

/** Parse a recipient field into a list (empty if absent). */
export function parseRecipients(input: unknown, field: string, issues: string[]): Address[] {
  if (input === undefined || input === null) return [];

  const list: readonly unknown[] = Array.isArray(input) ? input : [input];
  const out: Address[] = [];

  list.forEach((item, i) => {
    const parsed = parseAddress(item, Array.isArray(input) ? `${field}[${i}]` : field);

    if ('issue' in parsed) issues.push(parsed.issue);
    else out.push(parsed);
  });

  return out;
}
