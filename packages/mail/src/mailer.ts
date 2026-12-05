import { parseAddress, type Address, type AddressInput } from './address';
import {
  MailBatchError,
  MailError,
  MailSendError,
  MailTransportError,
  MailValidationError,
} from './errors';
import { prepareMessage, type Attachment, type MailMessage, type PreparedMessage } from './message';
import type { RenderOptions } from './render';
import type { MailTransport, SendResult, TransportContext, TransportResult } from './transport';

export interface RetryOptions {
  /** Retries per transport after the first attempt. Default 2. */
  retries?: number;
  /** First backoff delay in ms; it doubles per retry, with jitter. Default 250. */
  minDelay?: number;
  /** Longest backoff delay in ms. Default 5000. */
  maxDelay?: number;
  /**
   * Longest `Retry-After` to wait for, in ms. A provider asking for longer is not retried
   * (the next transport is tried instead). Default 30_000.
   */
  maxRetryAfter?: number;
}

export interface MailerOptions {
  /** Default sender for messages without `from`. */
  from?: AddressInput;
  /** One transport... */
  transport?: MailTransport;
  /** ...or several: each is tried in turn when the previous one fails (see `fallbackOnUnknown`). */
  transports?: readonly MailTransport[];
  /** Retries on the same transport for retryable failures (429, 5xx, network, timeout). */
  retries?: number | RetryOptions;
  /** Max ms per attempt, through an AbortSignal; 0 for none. Default 30_000. */
  timeout?: number;
  /**
   * Fall back to the next transport even after a failure that may have been delivered (a
   * timeout, a dropped connection, a 500): the message can then arrive twice. Default false:
   * only failures where the provider surely did not accept the message fall back.
   */
  fallbackOnUnknown?: boolean;
  /**
   * Retry a failure that may have been delivered (`delivery: 'unknown'`: a timeout, a dropped
   * connection, a 500) even on a transport without idempotency keys (Postmark, most custom
   * ones), on the spot and as a queued job: a message may then arrive twice. Default false:
   * such a message may be lost instead, and the error says so. Transports with idempotency
   * keys (Resend) retry these failures anyway, since the provider deduplicates.
   */
  retryUnknown?: boolean;
  /** How React templates are rendered. */
  render?: RenderOptions;
}

export interface SendOptions {
  /** Cancels the send, retries and fallback included; it rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Overrides the Mailer's per-attempt `timeout`. */
  timeout?: number;
  /**
   * Sent as the provider's idempotency key where supported (Resend), so retrying the same
   * logical send (e.g. from your own job) is not delivered twice. Default: a random UUID per
   * send, kept across its retries.
   */
  idempotencyKey?: string;
}

/** BullMQ job options for `mailer.queue()`, as in `@bunavel/queue` (`JobsOptions`). */
export interface MailJobOptions {
  delay?: number;
  attempts?: number;
  priority?: number;
  jobId?: string;
  backoff?: number | { type: 'fixed' | 'exponential' | (string & {}); delay?: number };
  removeOnComplete?: boolean | number | { age?: number; count?: number };
  removeOnFail?: boolean | number | { age?: number; count?: number };
  [option: string]: unknown;
}

export interface QueueMailOptions {
  jobOptions?: MailJobOptions;
  /** Kept in the job, so its retries reuse it. Default: a random UUID. */
  idempotencyKey?: string;
}

export interface QueuedMail {
  /** The BullMQ job id. */
  readonly jobId: string | undefined;
  readonly idempotencyKey: string;
}

/** What `mailer.queue()` stores in a job: final html/text, base64 attachments. Plain JSON. */
export interface MailJobData {
  readonly v: 1;
  readonly idempotencyKey: string;
  readonly message: MailMessage & { readonly attachments: readonly Attachment[] };
  /** When an earlier attempt of this job ended with an unknown outcome (ms since epoch). */
  readonly unknownAt?: number;
  /** The transport that had it: later attempts stay on it unless `fallbackOnUnknown`. */
  readonly unknownTransport?: string;
}

/** @internal What the processor learns about a job's attempts, to classify an abort. */
export interface AttemptTracker {
  /** The transport an attempt is in flight on, if any. */
  current?: MailTransport;
  /** The first transport whose attempt ended with an unknown outcome. */
  unknown?: MailTransport;
}

interface InternalSendOptions extends SendOptions {
  track?: AttemptTracker;
}

/** @internal How the Mailer reaches its queue, set by MailModule. */
export interface MailQueueLink {
  readonly name: string;
  readonly maxAttachmentBytes: number;
  add(name: 'send', data: MailJobData, opts?: MailJobOptions): Promise<{ id?: string }>;
}

/** @internal */
export const QUEUE = Symbol('bunavel:mail:queue');

interface Resolved {
  from: Address | undefined;
  transports: readonly MailTransport[];
  retries: Required<RetryOptions>;
  timeout: number;
  fallbackOnUnknown: boolean;
  retryUnknown: boolean;
  render: RenderOptions;
}

function checkMs(where: string, value: unknown): number {
  if (typeof value !== 'number' || Number.isNaN(value) || value < 0)
    throw new TypeError(`${where} must be a number of ms >= 0, got ${String(value)}`);
  return value;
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

// Visible ASCII, no spaces: Resend allows 256 characters, and batches append `:<from>-<to>`.
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,200}$/;

function idempotencyKeyOf(options: { idempotencyKey?: string }): string {
  const key = options.idempotencyKey;
  if (key === undefined) return crypto.randomUUID();
  if (typeof key !== 'string' || !IDEMPOTENCY_KEY.test(key))
    throw new MailValidationError([
      `idempotencyKey: expected 1 to 200 visible ASCII characters (no spaces), got ${JSON.stringify(key)}`,
    ]);
  return key;
}

/** Bun's fetch error codes for failures before the request reached the server. */
const NOT_CONNECTED = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ConnectionRefused',
  'FailedToOpenSocket',
  'UnableToConnect',
]);

const sleep = (ms: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** Runs `fn` on items with at most `limit` in flight; results in input order. */
async function pool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>) {
  const out: R[] = Array.from({ length: items.length });
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

/**
 * Sends mail through the configured transports, with validation, React rendering, retries,
 * timeouts and fallback. Inject it (`inject(Mailer)`) after `MailModule.forRoot()`, or
 * construct one directly in a script: `new Mailer({ transport: resend({ apiKey }) })`.
 */
export class Mailer {
  private readonly config: Resolved;
  /** @internal */
  [QUEUE]: MailQueueLink | undefined;

  constructor(options: MailerOptions) {
    this.config = resolveMailerOptions(options);
  }

  /** The transports, in fallback order. */
  get transports(): readonly MailTransport[] {
    return this.config.transports;
  }

  /**
   * Validates and renders a message as transports would receive it, without sending it:
   * for previews and tests. Throws MailValidationError listing every problem.
   */
  async prepare(message: MailMessage): Promise<PreparedMessage> {
    const prepared = await prepareMessage(message, this.config.from, this.config.render);
    const issues = this.config.transports.flatMap((t) => t.validate?.(prepared) ?? []);
    if (issues.length > 0) throw new MailValidationError(issues);
    return prepared;
  }

  /**
   * Sends one message. Resolves once a provider accepted it; rejects with
   * MailValidationError (nothing sent) or MailSendError (every transport failed).
   */
  async send(message: MailMessage, options: SendOptions = {}): Promise<SendResult> {
    options.signal?.throwIfAborted();
    const key = idempotencyKeyOf(options);
    const prepared = await this.prepare(message);
    return this.deliver(prepared, key, options);
  }

  /**
   * Sends several messages, using each transport's batch endpoint where it has one (Resend:
   * 100 per request, without attachments; Postmark: 500), and one by one otherwise. Every
   * message is validated before any is sent. Resolves with one result per message, in order;
   * if any message failed, rejects with MailBatchError, whose `results` hold the others.
   */
  async sendBatch(
    messages: readonly MailMessage[],
    options: SendOptions = {},
  ): Promise<SendResult[]> {
    options.signal?.throwIfAborted();
    if (!Array.isArray(messages)) throw new TypeError('sendBatch(): expected an array of messages');
    if (messages.length === 0) return [];
    const key = idempotencyKeyOf(options);
    const issues: string[] = [];
    const prepared = await Promise.all(
      messages.map((m, i) =>
        this.prepare(m).catch((error: unknown) => {
          if (!(error instanceof MailValidationError)) throw error;
          issues.push(...error.issues.map((issue) => `messages[${i}]: ${issue}`));
          return undefined;
        }),
      ),
    );
    if (issues.length > 0) throw new MailValidationError(issues);
    const ready = prepared as PreparedMessage[];
    const results: Array<SendResult | MailError | undefined> = Array.from({ length: ready.length });
    const { transports } = this.config;
    // Failures on earlier transports, per message, so a final error lists every attempt.
    const prior = new Map<number, MailTransportError[]>();
    const failed = (i: number, failures: readonly MailTransportError[]) =>
      this.sendError([...(prior.get(i) ?? []), ...failures]);

    let pending = ready.map((_, i) => i);
    for (let ti = 0; ti < transports.length && pending.length > 0; ti++) {
      const t = transports[ti]!;
      const last = ti === transports.length - 1;
      const batchable = t.sendBatch
        ? pending.filter((i) => t.supportsBatch?.(ready[i]!) ?? true)
        : [];
      const singles = pending.filter((i) => !batchable.includes(i));
      const next: number[] = [];
      // Refused inside a successful batch but surely not sent: retried alone on the next transport.
      const refused: number[] = [];

      const limit = Math.max(1, t.batchLimit ?? batchable.length);
      for (let start = 0; start < batchable.length; start += limit) {
        const chunk = batchable.slice(start, start + limit);
        const chunkKey = `${key}:${chunk[0]}-${chunk.at(-1)}`;
        const failures: MailTransportError[] = [];
        const out = await this.attempts(
          t,
          (ctx) =>
            t.sendBatch!(
              chunk.map((i) => ready[i]!),
              ctx,
            ),
          chunkKey,
          options,
          failures,
        );
        if (out === undefined) {
          for (const i of chunk) {
            if (!last && this.canFallback(failures)) {
              prior.set(i, [...(prior.get(i) ?? []), ...failures]);
              next.push(i);
            } else {
              results[i] = failed(i, failures);
            }
          }
          continue;
        }
        chunk.forEach((i, j) => {
          const r = out.value[j];
          if (r instanceof MailTransportError || r === undefined) {
            const refusal =
              r ??
              new MailTransportError(t.name, 'no result for this message in the batch', {
                delivery: 'unknown',
              });
            if (!last && this.canFallback([...(prior.get(i) ?? []), refusal])) {
              prior.set(i, [...(prior.get(i) ?? []), refusal]);
              refused.push(i);
            } else {
              results[i] = failed(i, [refusal]);
            }
          } else {
            results[i] = this.result(
              t,
              r,
              chunkKey,
              (prior.get(i)?.length ?? 0) + failures.length + 1,
            );
          }
        });
      }

      // One by one: from this transport on, or from the next one for batch refusals.
      const one = (i: number, from: number) => async () => {
        try {
          results[i] = await this.deliver(ready[i]!, `${key}:${i}`, options, from, prior.get(i));
        } catch (error) {
          if (!(error instanceof MailSendError)) throw error;
          results[i] = error;
        }
      };
      await pool(
        [...singles.map((i) => one(i, ti)), ...refused.map((i) => one(i, ti + 1))],
        5,
        (run) => run(),
      );
      pending = next;
    }

    const final = results as Array<SendResult | MailError>;
    if (final.some((r) => r instanceof MailError)) throw new MailBatchError(final);
    return final as SendResult[];
  }

  /**
   * Sends in the background through `@bunavel/queue` (`MailModule.forRoot({ queue })`).
   * React templates are rendered and attachments read now, so the job holds final html, text
   * and base64 attachments (up to `queue.maxAttachmentBytes`), never React elements. A
   * worker sends it with the same retries and fallback; a permanent failure (a 4xx) fails the
   * job without BullMQ retries, and so does an unknown outcome on a transport without
   * idempotency keys (unless `retryUnknown`).
   */
  async queue(message: MailMessage, options: QueueMailOptions = {}): Promise<QueuedMail> {
    const link = this[QUEUE];
    if (!link)
      throw new MailError(
        'mailer.queue() needs a queue: MailModule.forRoot({ ..., queue: {} }) with QueueModule.forRoot() (@bunavel/queue)',
      );
    const idempotencyKey = idempotencyKeyOf(options);
    const prepared = await this.prepare(message);
    const total = prepared.attachments.reduce((n, a) => n + a.content.byteLength, 0);
    if (total > link.maxAttachmentBytes)
      throw new MailValidationError([
        `attachments: ${total} bytes is over the ${link.maxAttachmentBytes}-byte limit for queued mail ` +
          '(MailModule queue.maxAttachmentBytes). Store large files and link to them, or send() directly',
      ]);
    const job = await link.add('send', toJobData(prepared, idempotencyKey), options.jobOptions);
    return { jobId: job.id, idempotencyKey };
  }

  /** @internal Sends a queued message (the built-in processor calls it). */
  async deliverJob(
    data: MailJobData,
    signal?: AbortSignal,
    track?: AttemptTracker,
  ): Promise<SendResult> {
    const prepared = await this.prepare(data.message);
    const options: InternalSendOptions = { ...(signal ? { signal } : {}), track };
    if (data.unknownTransport === undefined || this.config.fallbackOnUnknown)
      return this.deliver(prepared, data.idempotencyKey, options);
    // An earlier attempt may have been delivered by that transport: sending through another
    // one now could deliver twice, so this attempt stays on it (and doesn't fall back).
    const from = this.config.transports.findIndex((t) => t.name === data.unknownTransport);
    const earlier = new MailTransportError(
      data.unknownTransport,
      `an earlier attempt${data.unknownAt ? ` at ${new Date(data.unknownAt).toISOString()}` : ''} may have been delivered`,
      { retryable: false, delivery: 'unknown', code: 'earlier_unknown' },
    );
    if (from < 0)
      throw this.sendError([
        new MailTransportError(
          data.unknownTransport,
          `transport '${data.unknownTransport}' that had an unknown outcome is no longer configured; ` +
            'not sending through another transport',
          { retryable: false, delivery: 'unknown', code: 'earlier_unknown' },
        ),
      ]);
    return this.deliver(prepared, data.idempotencyKey, options, from, [earlier]);
  }

  /** @internal Whether a failure through another transport may fall back (for the processor). */
  get fallbackOnUnknown(): boolean {
    return this.config.fallbackOnUnknown;
  }

  /** @internal A transport by name. */
  transport(name: string): MailTransport | undefined {
    return this.config.transports.find((t) => t.name === name);
  }

  /** @internal Whether unknown outcomes may be retried on every transport anyway. */
  get retryUnknown(): boolean {
    return this.config.retryUnknown;
  }

  /**
   * @internal The shortest idempotency window of the idempotent transports, in ms
   * (Infinity if none says): a queued retry after it could deliver twice.
   */
  get idempotencyWindow(): number {
    return Math.min(
      ...this.config.transports.map((t) =>
        t.idempotent ? (t.idempotencyWindow ?? Infinity) : Infinity,
      ),
    );
  }

  /** Closes every transport that has a `close()`. */
  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.config.transports.map(async (t) => t.close?.()));
  }

  // ---- delivery ----

  private async deliver(
    prepared: PreparedMessage,
    idempotencyKey: string,
    options: SendOptions,
    from = 0,
    prior: readonly MailTransportError[] = [],
  ): Promise<SendResult> {
    const { transports } = this.config;
    const failures: MailTransportError[] = [...prior];
    for (let ti = from; ti < transports.length; ti++) {
      const t = transports[ti]!;
      const out = await this.attempts(
        t,
        (ctx) => t.send(prepared, ctx),
        idempotencyKey,
        options,
        failures,
      );
      if (out) return this.result(t, out.value, idempotencyKey, failures.length + 1);
      if (!this.canFallback(failures)) break;
    }
    throw this.sendError(failures);
  }

  /** A MailSendError, saying whether sending again could deliver twice. */
  private sendError(failures: readonly MailTransportError[]): MailSendError {
    const byName = new Map(this.config.transports.map((t) => [t.name, t]));
    const retrySafe =
      this.config.retryUnknown ||
      failures.every((f) => f.delivery === 'not_sent' || byName.get(f.transport)?.idempotent);
    return new MailSendError(failures, { retrySafe });
  }

  private result(
    t: MailTransport,
    r: TransportResult,
    idempotencyKey: string,
    attempts: number,
  ): SendResult {
    return {
      id: r.id,
      transport: t.name,
      idempotencyKey,
      attempts,
      ...(r.response === undefined ? {} : { response: r.response }),
    };
  }

  /** Fall back only if no attempt so far may have reached a provider, unless told to. */
  private canFallback(failures: readonly MailTransportError[]): boolean {
    return this.config.fallbackOnUnknown || failures.every((f) => f.delivery === 'not_sent');
  }

  /**
   * Calls a transport until it succeeds or its retries run out. Failures are appended to
   * `failures`; undefined means it gave up. A caller abort rejects with the signal's reason.
   */
  private async attempts<T>(
    t: MailTransport,
    call: (ctx: TransportContext) => Promise<T>,
    idempotencyKey: string,
    options: InternalSendOptions,
    failures: MailTransportError[],
  ): Promise<{ value: T } | undefined> {
    const { retries, minDelay, maxDelay, maxRetryAfter } = this.config.retries;
    const timeout = options.timeout ?? this.config.timeout;
    if (options.timeout !== undefined) checkMs('send(): timeout', timeout);
    for (let attempt = 1; ; attempt++) {
      options.signal?.throwIfAborted();
      try {
        if (options.track) options.track.current = t;
        const value = await this.once(t, call, { idempotencyKey, attempt }, timeout, options);
        if (options.track) options.track.current = undefined;
        return { value };
      } catch (error) {
        if (options.track && !options.signal?.aborted) options.track.current = undefined;
        if (options.signal?.aborted) throw options.signal.reason;
        if (error instanceof MailValidationError) throw error;
        const failure = error as MailTransportError;
        failures.push(failure);
        if (options.track && failure.delivery === 'unknown') options.track.unknown ??= t;
        if (!failure.retryable || attempt > retries) return undefined;
        // It may have gone out, and this provider can't deduplicate: a retry could send it twice.
        if (failure.delivery === 'unknown' && !t.idempotent && !this.config.retryUnknown)
          return undefined;
        let wait: number;
        if (failure.retryAfter !== undefined) {
          if (failure.retryAfter > maxRetryAfter) return undefined;
          wait = failure.retryAfter;
        } else {
          const base = Math.min(maxDelay, minDelay * 2 ** (attempt - 1));
          wait = base / 2 + Math.random() * (base / 2);
        }
        await sleep(wait, options.signal);
      }
    }
  }

  /** One attempt, bounded by `timeout`; any failure comes out as a MailTransportError. */
  private async once<T>(
    t: MailTransport,
    call: (ctx: TransportContext) => Promise<T>,
    ctx: { idempotencyKey: string; attempt: number },
    timeout: number,
    options: SendOptions,
  ): Promise<T> {
    const timer = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, timer.signal]) : timer.signal;
    let handle: ReturnType<typeof setTimeout> | undefined;
    // Raced as well as passed down, so a transport that ignores the signal still times out.
    const deadline = new Promise<never>((_, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      if (timeout > 0 && Number.isFinite(timeout))
        handle = setTimeout(
          () => timer.abort(new DOMException(`timed out after ${timeout} ms`, 'TimeoutError')),
          timeout,
        );
    });
    deadline.catch(() => {});
    try {
      return await Promise.race([call({ ...ctx, signal }), deadline]);
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason;
      if (error instanceof MailTransportError || error instanceof MailValidationError) throw error;
      if (timer.signal.aborted)
        throw new MailTransportError(t.name, `timed out after ${timeout} ms`, {
          code: 'timeout',
          retryable: true,
          delivery: 'unknown',
          cause: error,
        });
      const code = (error as { code?: unknown } | null)?.code;
      const notConnected = typeof code === 'string' && NOT_CONNECTED.has(code);
      const message = error instanceof Error ? error.message : String(error);
      throw new MailTransportError(t.name, `request failed: ${message}`, {
        code: typeof code === 'string' ? code : undefined,
        retryable: true,
        delivery: notConnected ? 'not_sent' : 'unknown',
        cause: error,
      });
    } finally {
      clearTimeout(handle);
      // Settle the race's listener: a long-lived caller signal mustn't collect one per attempt.
      if (!timer.signal.aborted) timer.abort();
    }
  }
}

function toJobData(m: PreparedMessage, idempotencyKey: string): MailJobData {
  return {
    v: 1,
    idempotencyKey,
    message: {
      from: m.from,
      to: m.to,
      cc: m.cc,
      bcc: m.bcc,
      replyTo: m.replyTo,
      subject: m.subject,
      ...(m.html === undefined ? {} : { html: m.html }),
      ...(m.text === undefined ? {} : { text: m.text }),
      attachments: m.attachments.map((a) => ({
        filename: a.filename,
        content: Buffer.from(a.content.buffer, a.content.byteOffset, a.content.byteLength).toString(
          'base64',
        ),
        encoding: 'base64' as const,
        contentType: a.contentType,
        ...(a.contentId === undefined ? {} : { contentId: a.contentId }),
      })),
      headers: m.headers,
      tags: m.tags,
      provider: m.provider,
    },
  };
}
