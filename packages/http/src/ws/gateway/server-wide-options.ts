import type { WebSocketHandler } from 'bun';
import type { SocketData } from '../client';
import type { CompiledGateway, SharedOption } from './gateway.types';

const SHARED_OPTIONS: readonly SharedOption[] = [
  'backpressureLimit',
  'closeOnBackpressureLimit',
  'perMessageDeflate',
];

/**
 * A comparable form of a shared option. perMessageDeflate is normalized per Bun's docs:
 * `true` means `{ compress: 'shared', decompress: 'shared' }`, `false` disables both, and
 * per direction `true`/`false` mean `'shared'`/`'disable'`.
 */
function canonical(key: SharedOption, value: unknown): string {
  if (key !== 'perMessageDeflate') return JSON.stringify(value);

  const side = (v: unknown) => (v === true ? 'shared' : v === false ? 'disable' : (v ?? 'default'));

  if (typeof value === 'boolean') return JSON.stringify([side(value), side(value)]);

  const { compress, decompress } = value as { compress?: unknown; decompress?: unknown };

  return JSON.stringify([side(compress), side(decompress)]);
}

/**
 * Bun takes one websocket handler per server, so these options can't differ between
 * gateways. Each is taken from whichever gateways set it; two gateways setting different
 * values is a boot error rather than one silently winning.
 */
export function serverWideOptions(
  gateways: CompiledGateway[],
): Pick<WebSocketHandler<SocketData>, SharedOption> {
  const out: Pick<WebSocketHandler<SocketData>, SharedOption> = {};

  for (const key of SHARED_OPTIONS) {
    let from: CompiledGateway | undefined;

    for (const gw of gateways) {
      const value = gw.shared[key];

      if (value === undefined) continue;

      if (!from) {
        from = gw;
        continue;
      }

      if (canonical(key, value) !== canonical(key, from.shared[key])) {
        throw new Error(
          `@WebSocketGateway ${from.name} and ${gw.name} set different ${key} values ` +
            `(${JSON.stringify(from.shared[key])} vs ${JSON.stringify(value)}). Bun applies ${key} ` +
            'to the whole server, so set it on one gateway or give them all the same value',
        );
      }
    }

    // One property at a time, by name: a computed key would hide which property changes.
    if (!from) continue;

    if (key === 'backpressureLimit') out.backpressureLimit = from.shared.backpressureLimit;
    else if (key === 'closeOnBackpressureLimit')
      out.closeOnBackpressureLimit = from.shared.closeOnBackpressureLimit;
    else out.perMessageDeflate = from.shared.perMessageDeflate;
  }

  return out;
}
