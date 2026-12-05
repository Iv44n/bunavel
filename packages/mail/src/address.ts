/** An address with an optional display name. */
export interface Address {
  readonly name?: string;
  readonly address: string;
}

/** `'ada@example.com'`, `'Ada Lovelace <ada@example.com>'` or `{ name, address }`. */
export type AddressInput = string | Address;

/** One address or a list. */
export type Recipients = AddressInput | readonly AddressInput[];

// CR, LF and NUL end a header line: in a subject, name or address they let the caller add
// headers (Bcc...) of their own. Other line breaks (NEL U+0085, U+2028, U+2029) may be
// treated as one by some software, and other C0/C1 controls and DEL don't belong in headers.
// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const LINE_BREAK = /[\r\n\u0085\u2028\u2029]/;
// Deliberately loose (local@domain, nothing that would break a header): providers do the
// real check, and RFC 5322 allows far more than a regex should try to.
const ADDRESS = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+$/;
const NAMED = /^\s*(?:"((?:[^"\\]|\\.)*)"|([^<>"]*?))\s*<([^<>]*)>\s*$/;

/** Why a header value is unsafe, or undefined. */
export function unsafeHeaderValue(value: string): string | undefined {
  if (LINE_BREAK.test(value)) return 'contains a line break (CR/LF), which could inject headers';
  if (CONTROL.test(value)) return 'contains a control character';
  return undefined;
}

/** An address that failed to parse: what's wrong with it. */
export interface AddressIssue {
  readonly issue: string;
}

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
    const named = NAMED.exec(input);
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

export function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value === 'object' ? 'an object' : `${typeof value} ${String(value)}`;
}
