/** ms until a ping could go again, while a PINGRESP is awaited. */
export function untilPing(
  every: number,
  sincePing: number,
  sinceWrite: number,
  blocked: boolean,
): number {
  if (sincePing < every) return every - sincePing;

  return blocked ? every : every - sinceWrite;
}

/** A protocol error, with a code so the client reports it as an `error`. */
export function protocolFailure(message: string): Error & { code: string } {
  return Object.assign(new Error(`MQTT: protocol error: ${message}`), {
    code: 'ERR_MQTT_PROTOCOL',
  });
}

/** Why a socket closed: the socket's error when it has a code (or nothing else is known). */
export function closeReason(
  error: (Error & { code?: string | number }) | undefined,
  reason: string | undefined,
): Error | undefined {
  if (error && (error.code || !reason)) return error;

  return reason ? new Error(reason, { cause: error }) : undefined;
}
