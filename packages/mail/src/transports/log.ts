import { formatAddress } from '../address/format-address';
import type { PreparedMessage } from '../interfaces/prepared-message.interface';
import type { MailTransport } from '../interfaces/transport.interface';

export interface LogTransportOptions {
  /** Default `'log'`. */
  name?: string;
  /** Where lines go. Default `console.info`. */
  logger?: (line: string) => void;
  /** Also print the text part (or the HTML when there is none). Default false. */
  body?: boolean;
}

function size(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} kB`;
}

/** One line per message, for development. Nothing is sent. */
export function describeMessage(m: PreparedMessage): string {
  const parts = [`from=${formatAddress(m.from)}`, `to=${m.to.map(formatAddress).join(', ')}`];

  if (m.cc.length) parts.push(`cc=${m.cc.map(formatAddress).join(', ')}`);

  if (m.bcc.length) parts.push(`bcc=${m.bcc.map(formatAddress).join(', ')}`);

  parts.push(`subject=${JSON.stringify(m.subject)}`);
  const body: string[] = [];

  if (m.html !== undefined) body.push(`html ${size(new TextEncoder().encode(m.html).length)}`);

  if (m.text !== undefined) body.push('text');

  if (m.attachments.length)
    body.push(
      m.attachments
        .map((a) => `${a.filename} (${a.contentType}, ${size(a.content.byteLength)})`)
        .join(', '),
    );

  return `${parts.join(' ')} [${body.join('; ')}]`;
}

/** Logs each message instead of sending it: a development transport. */
export function logTransport(options: LogTransportOptions = {}): MailTransport {
  const name = options.name ?? 'log';
  const logger = options.logger ?? ((line: string) => console.info(line));
  let seq = 0;

  return {
    name,
    idempotent: true, // nothing is delivered, so a retry can't duplicate anything
    async send(message) {
      const id = `${name}-${++seq}`;

      logger(`[bunavel:mail] ${id} ${describeMessage(message)}`);

      if (options.body) logger(message.text ?? message.html ?? '');

      return { id };
    },
  };
}
