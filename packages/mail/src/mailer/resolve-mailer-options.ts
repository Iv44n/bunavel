import { parseAddress } from '../address/parse-address';
import type { Address } from '../interfaces/address.interface';
import type { MailerOptions, RetryOptions } from '../interfaces/mailer-options.interface';
import type { RenderOptions } from '../interfaces/render-options.interface';
import type { MailTransport } from '../interfaces/transport.interface';
import { checkMs } from '../utils/check-ms';

export interface Resolved {
  from: Address | undefined;
  transports: readonly MailTransport[];
  retries: Required<RetryOptions>;
  timeout: number;
  fallbackOnUnknown: boolean;
  retryUnknown: boolean;
  render: RenderOptions;
}

export function resolveMailerOptions(options: MailerOptions, where = 'Mailer'): Resolved {
  if (typeof options !== 'object' || options === null)
    throw new TypeError(`${where}: options are required`);

  if (options.transport && options.transports)
    throw new TypeError(`${where}: give either \`transport\` or \`transports\`, not both`);

  const transports = options.transports ?? (options.transport ? [options.transport] : []);

  if (!Array.isArray(transports) || transports.length === 0)
    throw new TypeError(
      `${where}: a transport is required, e.g. { transport: resend({ apiKey }) } or { transport: logTransport() } in development`,
    );

  const names = new Set<string>();

  transports.forEach((t: MailTransport, i: number) => {
    if (typeof t !== 'object' || t === null || typeof t.send !== 'function')
      throw new TypeError(`${where}: transports[${i}] is not a transport (no send())`);

    if (typeof t.name !== 'string' || t.name === '')
      throw new TypeError(`${where}: transports[${i}] needs a name`);

    if (names.has(t.name))
      throw new TypeError(
        `${where}: two transports are named "${t.name}"; give one another name ({ name })`,
      );

    names.add(t.name);
  });
  let from: Address | undefined;

  if (options.from !== undefined) {
    const parsed = parseAddress(options.from, 'from');

    if ('issue' in parsed) throw new TypeError(`${where}: ${parsed.issue}`);

    from = parsed;
  }

  const r: RetryOptions =
    typeof options.retries === 'number' ? { retries: options.retries } : (options.retries ?? {});
  const retries = r.retries ?? 2;

  if (!Number.isInteger(retries) || retries < 0)
    throw new TypeError(`${where}: retries must be an integer >= 0, got ${String(retries)}`);

  return {
    from,
    transports: [...transports],
    retries: {
      retries,
      minDelay: checkMs(`${where}: retries.minDelay`, r.minDelay ?? 250),
      maxDelay: checkMs(`${where}: retries.maxDelay`, r.maxDelay ?? 5000),
      maxRetryAfter: checkMs(`${where}: retries.maxRetryAfter`, r.maxRetryAfter ?? 30_000),
    },
    timeout: checkMs(`${where}: timeout`, options.timeout ?? 30_000),
    fallbackOnUnknown: options.fallbackOnUnknown ?? false,
    retryUnknown: options.retryUnknown ?? false,
    render: { ...options.render },
  };
}
