/**
 * The `mqtt` (mqtt.js) connect options bunavel's client can't honour. Each is refused with an
 * error naming `client: 'mqtt.js'`, rather than ignored: ignored, it would connect elsewhere
 * (`servers`), unencrypted or unproxied (`socksProxy`), or lose state the caller counts on
 * (`incomingStore`). Options that only tune mqtt.js internals with no visible effect here
 * (`writeCache`, `timerVariant`, `log`, `encoding`, `binary`, `objectMode`, `defaultProtocol`)
 * are let through.
 */
const UNSUPPORTED: Record<string, string> = {
  servers: 'a list of servers (servers)',
  socksProxy: 'SOCKS proxies (socksProxy)',
  socksTimeout: 'SOCKS proxies (socksTimeout)',
  unixSocket: 'Unix sockets (unixSocket)',
  path: 'Unix socket or WebSocket paths (path)',
  wsOptions: 'MQTT over WebSockets (wsOptions)',
  transformWsUrl: 'MQTT over WebSockets (transformWsUrl)',
  createWebsocket: 'MQTT over WebSockets (createWebsocket)',
  forceNativeWebSocket: 'MQTT over WebSockets (forceNativeWebSocket)',
  browserBufferSize: 'browser streams (browserBufferSize)',
  browserBufferTimeout: 'browser streams (browserBufferTimeout)',
  my: 'Alipay mini programs (my)',
  authPacket: 'MQTT 5 enhanced authentication (authPacket)',
  customHandleAcks: 'custom acknowledgements (customHandleAcks)',
  incomingStore: 'message stores (incomingStore)',
  outgoingStore: 'message stores (outgoingStore)',
  messageIdProvider: 'custom packet ids (messageIdProvider)',
  autoUseTopicAlias: 'topic aliases on publish (autoUseTopicAlias)',
  autoAssignTopicAlias: 'topic aliases on publish (autoAssignTopicAlias)',
  subscribeBatchSize: 'batched subscriptions (subscribeBatchSize)',
  // Node's TLS options that Bun.connect doesn't take.
  pfx: 'PFX certificates (pfx)',
  checkServerIdentity: 'a custom server identity check (checkServerIdentity)',
  secureContext: 'a TLS secure context (secureContext)',
  secureProtocol: 'secureProtocol',
  minVersion: 'a minimum TLS version (minVersion)',
  maxVersion: 'a maximum TLS version (maxVersion)',
  ecdhCurve: 'ecdhCurve',
  sigalgs: 'sigalgs',
  session: 'TLS session resumption (session)',
};

export const refuse = (what: string): never => {
  throw new Error(`MQTT: the bunavel client doesn't support ${what}; use client: 'mqtt.js'`);
};

/** Throws for an option of `mqtt` this client can't honour (see above). */
export function refuseUnsupported(options: Record<string, unknown>): void {
  for (const [key, what] of Object.entries(UNSUPPORTED))
    if (options[key] !== undefined) refuse(what);

  // mqtt.js reads a SOCKS proxy from the environment when the option isn't given.
  if (options.socksProxy === undefined && process.env.MQTTJS_SOCKS_PROXY)
    refuse('SOCKS proxies (MQTTJS_SOCKS_PROXY is set)');

  if (options.reschedulePings === false) refuse('reschedulePings: false');

  const props = options.properties as Record<string, unknown> | undefined;

  if (props?.authenticationMethod !== undefined || props?.authenticationData !== undefined)
    refuse('MQTT 5 enhanced authentication (AUTH)');
}
