import { currentObservedCall, epochMs, type ObservedCall } from '@bunavel/core/internal';
import { JsonFormatter } from './format/json-format';
import { jsonValue, quote } from './format/json-text';
import { PrettyFormatter } from './format/pretty-format';
import { Redactor } from './format/redactor';
import { Sanitizer } from './format/sanitize';
import { serializeReq, serializeRes } from './format/serialize-error';
import { put, truncate } from './format/values';
import type { LineFormatter } from './interfaces/line-formatter.interface';
import type { LogRecord } from './interfaces/log-record.interface';
import type { LogSink } from './interfaces/log-sink.interface';
import type { ResolvedLoggerOptions } from './interfaces/resolved-logger-options.interface';
import { LEVEL_NAMES, LEVELS, type LogLevel } from './logger.constants';
import { createSink, isLoggerLike } from './output/destinations';
import { forwarder } from './output/forward';

/** What one log call carries, parsed from its arguments. */
export interface LogParts {
  msg: string;
  err?: unknown;
  fields?: Readonly<Record<string, unknown>>;
}

/**
 * What every Logger of one LoggerModule shares: the level, the sanitizer, the formatter and
 * the sink. Logger methods check the level and hand over; this does the rest and never
 * throws into the caller.
 */
export class LoggerCore {
  levelValue: number;
  private levelName: LogLevel;
  readonly sanitizer: Sanitizer;
  readonly formatter: LineFormatter;
  readonly sink: LogSink | undefined;
  private readonly forward: ((rec: LogRecord) => void) | undefined;
  /** Testing captures and other listeners: every record written. */
  readonly taps = new Set<(rec: LogRecord) => void>();
  /** The JSON formatter when lines go to a sink as JSON: emitFixed() writes lines itself. */
  private readonly json: JsonFormatter | undefined;

  constructor(readonly options: ResolvedLoggerOptions) {
    this.levelName = options.level;
    this.levelValue = LEVELS[options.level];
    const redactor = options.redact ? new Redactor(options.redact) : undefined;

    this.sanitizer = new Sanitizer({
      limits: options.limits,
      redactor,
      // No prototype: a field named `constructor` or `toString` has no serializer.
      serializers: Object.assign(
        Object.create(null) as Record<string, (value: unknown) => unknown>,
        { req: serializeReq, res: serializeRes },
        options.serializers,
      ),
    });
    this.formatter =
      options.format === 'json'
        ? new JsonFormatter(options.timestamp)
        : new PrettyFormatter(options.colors);
    const destination = options.destination;

    this.forward = isLoggerLike(destination) ? forwarder(destination, this.formatter) : undefined;
    this.json =
      this.formatter instanceof JsonFormatter && !this.forward ? this.formatter : undefined;
    this.sink = createSink(destination, options.buffer, (dropped) =>
      this.formatter.format(
        this.record(
          40,
          { msg: `logger dropped ${dropped} line(s): the destination was too slow or failed` },
          undefined,
          undefined,
          undefined,
        ),
      ),
    );
  }

  get level(): LogLevel {
    return this.levelName;
  }

  set level(level: LogLevel) {
    if (!Object.hasOwn(LEVELS, level)) throw new Error(`Unknown log level "${level}"`);

    this.levelName = level;
    this.levelValue = LEVELS[level];
  }

  /**
   * Writes one line. `prepared` is the logger's base fields and bindings, already sanitized;
   * `call` the observed call whose request id and fields it carries (default: the current).
   */
  emit(
    levelValue: number,
    parts: LogParts,
    context: string | undefined,
    prepared: Readonly<Record<string, unknown>> | undefined,
    call: ObservedCall | undefined = currentObservedCall(),
    /** `prepared` as JSON (the logger's fieldsJson()): lets a JSON line skip the record. */
    preparedJson?: string,
  ): void {
    try {
      if (
        preparedJson !== undefined &&
        this.json !== undefined &&
        this.taps.size === 0 &&
        call?.fields === undefined &&
        levelValue < LEVELS.fatal
      ) {
        const line = this.directLine(levelValue, parts, context, prepared, preparedJson, call);

        if (line !== undefined) {
          this.sink!.write(line);

          return;
        }
      }

      const rec = this.record(levelValue, parts, context, prepared, call);

      if (this.forward) this.forward(rec);
      else this.sink?.write(this.formatter.format(rec));

      for (const tap of this.taps) tap(rec);

      if (levelValue >= LEVELS.fatal) this.sink?.flushSync();
    } catch (error) {
      this.failed(levelValue, error);
    }
  }

  /**
   * Whether a line can be written directly (writeDirect()): a JSON sink, nobody capturing
   * records, and no fields assigned to the call that would need sanitizing.
   */
  direct(levelValue: number, call: ObservedCall): boolean {
    return (
      this.json !== undefined &&
      this.taps.size === 0 &&
      call.fields === undefined &&
      levelValue < LEVELS.fatal
    );
  }

  /**
   * Writes a line from parts already in JSON (access logs): `context` and `msg` quoted,
   * `fields` as `,"key":value` each (the logger's prepared fields, then the line's own).
   */
  writeDirect(
    levelValue: number,
    context: string,
    msg: string,
    fields: string,
    call: ObservedCall,
  ): void {
    try {
      let line = `${this.json!.head(epochMs(call.startNs + call.durationNs), LEVEL_NAMES[levelValue]!)},"context":${context},"msg":${msg}`;
      const id = call.requestId;

      if (id !== undefined) line += `,"requestId":${quote(id)}`;

      const traceId = call.traceId;

      if (traceId !== undefined) line += `,"traceId":"${traceId}","spanId":"${call.spanId}"`;

      this.sink!.write(`${line}${fields}}\n`);
    } catch (error) {
      this.failed(levelValue, error);
    }
  }

  /**
   * A string as a record would carry it: cut to the length limit, credentials stripped when
   * messages redaction is on (a quick check first; most strings never get past it). For
   * lines written directly, which skip the sanitizer.
   */
  clean(value: string): string {
    const s = this.sanitizer.config;
    const max = s.limits.maxStringLength;

    return s.redactor ? s.redactor.cut(value, max) : truncate(value, max);
  }

  /**
   * A JSON line written without a record: the logger's base fields and bindings go in as the
   * JSON they were prepared to once, the line's own fields after them. Undefined when one of
   * the line's fields has a key already written (a binding's, the request id's): the record
   * path then merges them.
   */
  private directLine(
    levelValue: number,
    parts: LogParts,
    context: string | undefined,
    prepared: Readonly<Record<string, unknown>> | undefined,
    preparedJson: string,
    call: ObservedCall | undefined,
  ): string | undefined {
    const s = this.sanitizer;
    let own = '';

    if (parts.fields) {
      const out: Record<string, unknown> = {};

      s.fields(parts.fields, out);

      for (const key in out) {
        if (
          key === 'requestId' ||
          key === 'traceId' ||
          key === 'spanId' ||
          (prepared !== undefined && Object.hasOwn(prepared, key))
        )
          return undefined;

        own += `,${quote(key)}:${jsonValue(out[key])}`;
      }
    }

    let line = this.json!.head(Date.now(), LEVEL_NAMES[levelValue]!);

    if (context !== undefined) line += `,"context":${quote(context)}`;

    line += `,"msg":${quote(this.clean(parts.msg))}`;

    if (call) {
      if (call.requestId !== undefined) line += `,"requestId":${quote(call.requestId)}`;

      if (call.traceId !== undefined)
        line += `,"traceId":${quote(call.traceId)},"spanId":${jsonValue(call.spanId)}`;
    }

    line += preparedJson + own;

    if (parts.err !== undefined) line += `,"err":${JSON.stringify(s.error(parts.err))}`;

    return `${line}}\n`;
  }

  /** Prepared fields as JSON (`,"k":v` each). */
  preparedJson(prepared: Readonly<Record<string, unknown>>): string {
    let chunk = '';

    for (const key in prepared) chunk += `,${quote(key)}:${jsonValue(prepared[key])}`;

    return chunk;
  }

  private record(
    levelValue: number,
    parts: LogParts,
    context: string | undefined,
    prepared: Readonly<Record<string, unknown>> | undefined,
    call: ObservedCall | undefined,
  ): LogRecord {
    const s = this.sanitizer;
    const fields: Record<string, unknown> = {};

    if (call) {
      if (call.requestId !== undefined) fields.requestId = call.requestId;

      if (call.traceId !== undefined) {
        fields.traceId = call.traceId;
        fields.spanId = call.spanId;
      }
    }

    if (prepared) for (const key in prepared) put(fields, key, prepared[key]);

    if (call?.fields) s.fields(call.fields, fields);

    if (parts.fields) {
      // The line's own fields win; a binding or assigned field of the same name is kept as
      // `_name` (the direct path, which can't merge, falls back here on such a clash).
      const own: Record<string, unknown> = {};

      s.fields(parts.fields, own);

      for (const key in own) {
        if (Object.hasOwn(fields, key)) {
          // `_key` taken too (a field of that name): one more underscore, until free.
          let moved = `_${key}`;

          while (Object.hasOwn(fields, moved) || Object.hasOwn(own, moved)) moved = `_${moved}`;

          put(fields, moved, fields[key]);
        }

        put(fields, key, own[key]);
      }
    }

    return {
      time: Date.now(),
      level: LEVEL_NAMES[levelValue]!,
      levelValue,
      msg: this.clean(parts.msg),
      context,
      fields,
      err: parts.err === undefined ? undefined : s.error(parts.err),
    };
  }

  /** Base fields and bindings, sanitized once per logger. */
  prepare(
    ...sources: Array<Readonly<Record<string, unknown>> | undefined>
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};

    for (const src of sources) if (src) this.sanitizer.fields(src, out);

    return out;
  }

  /** The line itself failed (a serializer bug): say so, plainly, rather than lose it silently. */
  /** @internal */
  failed(levelValue: number, error: unknown): void {
    try {
      const msg = `logger failed to write a ${LEVEL_NAMES[levelValue] ?? 'log'} line: ${(error as Error)?.message ?? String(error)}`;

      this.sink?.write(
        `${JSON.stringify({ time: new Date().toISOString(), level: 'error', msg })}\n`,
      );
    } catch {}
  }

  flush(): Promise<void> {
    return this.sink?.flush() ?? Promise.resolve();
  }

  close(): Promise<void> {
    return this.sink?.close() ?? Promise.resolve();
  }
}
