/**
 * Headers a client sends: text values only, since not every transport can carry anything
 * else (NATS and MQTT 5 headers are strings). Anything else is a TypeError now, not a value
 * a server reads differently per transport.
 */
export function checkHeaders(
  headers: Record<string, string> | undefined,
  method: 'send' | 'emit',
): Record<string, string> | undefined {
  if (headers === undefined) return undefined;

  if (typeof headers !== 'object' || headers === null)
    throw new TypeError(`${method}(): headers must be an object of strings`);

  for (const [key, value] of Object.entries(headers))
    if (typeof value !== 'string')
      throw new TypeError(
        `${method}(): header "${key}" must be a string, got ${value === null ? 'null' : typeof value} (convert it with String())`,
      );

  return headers;
}
