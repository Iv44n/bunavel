/**
 * The Session Expiry Interval a session asked to persist (`clean: false`) gets over MQTT 5
 * unless one is given: 0xFFFFFFFF, which the spec reads as "never expires", so the broker's
 * own limit applies (EMQX caps it at 2 hours by default). That is what `clean: false` means
 * over MQTT 3.1.1, where a session lasts until the broker drops it; over MQTT 5 a session
 * without the property ends with its connection (the interval defaults to 0).
 */
export const PERSISTENT_SESSION_EXPIRY = 0xffffffff;

/** Connect options with PERSISTENT_SESSION_EXPIRY added where MQTT 5 needs it. */
export function withSessionExpiry<T extends Record<string, unknown>>(options: T): T {
  const properties = options.properties as Record<string, unknown> | undefined;

  if (
    options.protocolVersion !== 5 ||
    options.clean !== false ||
    properties?.sessionExpiryInterval !== undefined
  )
    return options;

  return {
    ...options,
    properties: { ...properties, sessionExpiryInterval: PERSISTENT_SESSION_EXPIRY },
  };
}
