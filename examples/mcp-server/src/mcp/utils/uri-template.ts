/**
 * Matches a URI against a simple RFC 6570 template, where each `{name}` stands for one path
 * segment: `matchTemplate('helpdesk://tickets/{id}', 'helpdesk://tickets/T-1001')` returns
 * `{ id: 'T-1001' }`. Returns undefined when the URI doesn't fit.
 */
export function matchTemplate(template: string, uri: string): Record<string, string> | undefined {
  const names: string[] = [];
  const pattern = template
    .split(/(\{[^}]+\})/)
    .map((part) => {
      const name = /^\{([^}]+)\}$/.exec(part)?.[1];

      if (!name) return RegExp.escape(part);

      names.push(name);

      return '([^/?#]+)';
    })
    .join('');
  const match = new RegExp(`^${pattern}$`).exec(uri);

  if (!match) return undefined;

  try {
    return Object.fromEntries(
      names.map((name, i) => [name, decodeURIComponent(match[i + 1] ?? '')]),
    );
  } catch {
    return undefined; // a malformed %-escape matches nothing
  }
}
