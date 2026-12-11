import type { TLSOptions } from 'bun';

/** Where the client connects, read from a broker URL and the TLS options. */
export interface MqttTarget {
  hostname: string;
  port: number;
  /** For Bun.connect: `true`, or the options (never `{}`, which Bun 1.4.5 reads as no TLS). */
  tls: TLSOptions | true | undefined;
  username: string | undefined;
  password: string | undefined;
  /** The URL's `?clientId=`, as mqtt.js reads it. */
  clientId?: string;
  /** The URL without its credentials, for messages. */
  label: string;
}

const SCHEMES: Record<string, { tls: boolean; port: number }> = {
  'mqtt:': { tls: false, port: 1883 },
  'tcp:': { tls: false, port: 1883 },
  'mqtts:': { tls: true, port: 8883 },
  'ssl:': { tls: true, port: 8883 },
  'tls:': { tls: true, port: 8883 },
};

/** The options of `mqtt` that configure TLS, as Bun.connect takes them. */
const TLS_KEYS = [
  'ca',
  'cert',
  'key',
  'passphrase',
  'rejectUnauthorized',
  'servername',
  'ciphers',
  'ALPNProtocols',
  'secureOptions',
  'crl',
  'dhParamsFile',
] as const;

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const WEBSOCKETS =
  "MQTT: the bunavel client doesn't speak MQTT over WebSockets (ws://, wss://); use client: 'mqtt.js' for those";

/**
 * Reads a broker URL: `mqtt://` and `tcp://` (default port 1883), `mqtts://`, `ssl://` and
 * `tls://` (TLS, default port 8883), or a bare `host:port`; credentials as `user:pass@`. An
 * empty URL means none: `protocol`, `host` and `port` (as `mqtt` takes them) say where, by
 * default `mqtt://localhost`. As in `mqtt`, the `protocol` option wins over the URL's scheme,
 * and `host` and `port` over its own. A `cert` and `key` on a plaintext scheme turn TLS on (as
 * in `mqtt`); a `ca` alone there is refused. `ws://` and `wss://` (MQTT over WebSockets) are refused:
 * this client speaks TCP and TLS only. Errors never repeat the credentials.
 */
export function mqttTarget(url: string, options: Record<string, unknown> = {}): MqttTarget {
  const given = url === '' ? 'mqtt://localhost' : url;
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `mqtt://${given}`;
  let parsed: URL;

  try {
    parsed = new URL(full);
  } catch {
    throw new Error('MQTT: not a broker URL (expected mqtt://host:port, or host:port)');
  }

  const option = options.protocol;
  const protocol =
    typeof option === 'string' && option !== ''
      ? `${option.toLowerCase().replace(/:$/, '')}:`
      : parsed.protocol;

  if (protocol === 'ws:' || protocol === 'wss:') throw new Error(WEBSOCKETS);

  const known = SCHEMES[protocol];

  if (!known)
    throw new Error(
      `MQTT: a broker URL starts with one of ${Object.keys(SCHEMES)
        .map((s) => `${s}//`)
        .join(', ')}, not ${protocol}//`,
    );

  const custom = typeof options.tls === 'object' && options.tls !== null;
  // A client certificate and key on a plaintext scheme mean TLS, as `mqtt` reads them.
  const upgraded = !known.tls && options.cert !== undefined && options.key !== undefined;
  const scheme = upgraded ? { tls: true, port: 8883 } : known;

  // mqtt.js ignores a ca there and connects unencrypted; refused here, as a likely mistake.
  if (!scheme.tls && options.tls !== true && !custom && options.ca !== undefined)
    throw new Error(
      `MQTT: a ca is given for ${protocol}//, which is not TLS; use mqtts:// (or tls: true)`,
    );

  const hostname =
    (options.hostname as string | undefined) ??
    (options.host as string | undefined) ??
    (parsed.hostname.replace(/^\[(.*)\]$/, '$1') || 'localhost');
  const port = Number(options.port ?? (parsed.port || scheme.port));

  if (!Number.isInteger(port) || port <= 0 || port > 65_535)
    throw new Error(`MQTT: not a port: ${String(options.port ?? parsed.port)}`);

  const keys = TLS_KEYS.some((k) => options[k] !== undefined);
  let tls: TLSOptions | undefined;

  if (scheme.tls || options.tls === true || custom) {
    tls = { ...(custom ? (options.tls as TLSOptions) : {}) };

    if (keys)
      for (const k of TLS_KEYS) {
        if (options[k] === undefined) continue;

        if (k === 'servername') tls.serverName = options[k] as string;
        else (tls as Record<string, unknown>)[k] = options[k];
      }

    // SNI names a host, never an IP address.
    if (!/^[\d.]+$/.test(hostname) && !hostname.includes(':')) tls.serverName ??= hostname;
  }

  return {
    hostname,
    port,
    tls: tls && Object.keys(tls).length === 0 ? true : tls,
    username: parsed.username ? decoded(parsed.username) : undefined,
    password: parsed.password ? decoded(parsed.password) : undefined,
    clientId: url === '' ? undefined : (parsed.searchParams.get('clientId') ?? undefined),
    // TLS turned on by options (cert and key, tls) on a plaintext scheme shows as mqtts://.
    label: `${tls && !known.tls ? 'mqtts:' : protocol}//${hostname.includes(':') ? `[${hostname}]` : hostname}:${port}`,
  };
}
