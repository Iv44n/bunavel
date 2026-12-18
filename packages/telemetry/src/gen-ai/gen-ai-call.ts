import type { Attributes, ObservedCall } from '@bunavel/core/internal';
import type {
  GenAiApiReader,
  GenAiMessage,
  GenAiPart,
} from '../interfaces/gen-ai-api-reader.interface';
import type {
  ResolvedGenAi,
  ResolvedGenAiEndpoint,
} from '../interfaces/resolved-telemetry-options.interface';
import { ABANDONED_ATTRIBUTE, MAX_BODY_BYTES } from './gen-ai.constants';
import { GenAiRecord } from './gen-ai-record';
import { matchEndpoint } from './match-endpoint';
import { SseParser } from './sse-parser';
import { parseJson, readBounded } from './utils/body';
import { bounded, MAX_VALUE, syncBody, withBody } from './utils/call-helpers';
import { clipContent } from './utils/clip-content';
import { cutString, isObject, type Json } from './utils/json-fields';
import { observeStream, type StreamOutcome } from './utils/observe-stream';

/**
 * One fetch() recognized as an LLM call: the request body read before it is sent (span name
 * `chat claude-sonnet-4-5`, `gen_ai.request.*`), the response body observed as the caller
 * reads it, and the call ended once the response is complete, with `gen_ai.response.*` and
 * `gen_ai.usage.*`.
 */
export class GenAiCall {
  private readonly reader: GenAiApiReader;
  private readonly record: GenAiRecord;
  private readonly startNs = Bun.nanoseconds();
  private model: string | undefined;
  private stream: boolean;
  private requestAttributes: Attributes = {};
  private input: GenAiMessage[] | undefined;
  private system: GenAiPart[] | undefined;
  private firstChunkNs: number | undefined;

  /**
   * The call for `url`, if it is an LLM endpoint the app recognizes. A match by path alone
   * also needs a request body that looks like the API's: other services use these paths.
   */
  static of(
    genAi: ResolvedGenAi,
    method: string,
    url: URL | undefined,
    input: string | URL | Request,
    init: RequestInit | undefined,
    capture: boolean,
  ): GenAiCall | undefined {
    if (!url || method !== 'POST') return undefined;

    let body: Json | undefined;
    let read = false;

    const bodyNow = () => {
      if (!read) {
        read = true;
        body = syncBody(init);
      }

      return body;
    };

    const endpoint = matchEndpoint(genAi.endpoints, url, (e) => {
      const b = bodyNow();

      return b !== undefined && e.reader.looksLike(b);
    });

    if (!endpoint) return undefined;

    const call = new GenAiCall(endpoint, url, capture ? genAi.captureLength : 0);

    if (bodyNow()) call.applyRequest(body!);
    else if (init?.body == null && input instanceof Request) call.readRequestObject(input);

    return call;
  }

  private constructor(
    private readonly endpoint: ResolvedGenAiEndpoint,
    url: URL,
    private readonly captureLength: number,
  ) {
    this.reader = endpoint.reader;
    this.record = new GenAiRecord(captureLength);
    const model = this.reader.modelOf?.(url);

    this.model = model === undefined ? undefined : cutString(model, MAX_VALUE);
    this.stream = this.reader.streamsOf?.(url) ?? false;
  }

  /** `chat gpt-4o`, or the operation alone while the model is unknown. */
  get spanName(): string {
    return this.model ? `${this.reader.operation} ${this.model}` : this.reader.operation;
  }

  /** The attributes known before the request is sent. */
  startAttributes(): Attributes {
    return bounded({
      'gen_ai.operation.name': this.reader.operation,
      'gen_ai.provider.name': this.endpoint.provider,
      'gen_ai.request.model': this.model,
      'gen_ai.request.stream': this.stream || undefined,
      ...this.requestAttributes,
    });
  }

  /**
   * A Request's body, from a clone read up to MAX_BODY_BYTES (cancelled past it; skipped
   * when its length says it is bigger). The call doesn't wait for it: what it has read by
   * the end is what the span gets.
   */
  private readRequestObject(request: Request): void {
    if (!request.body || request.bodyUsed) return;

    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return;

    try {
      readBounded(request.clone().body!).then(
        (text) => {
          const body = parseJson(text);

          if (isObject(body)) this.applyRequest(body);
        },
        () => {},
      );
    } catch {
      // A body that can't be cloned: no request attributes.
    }
  }

  private applyRequest(body: Json): void {
    try {
      const info = this.reader.request(body, this.captureLength > 0);

      this.model ??= info.model === undefined ? undefined : cutString(info.model, MAX_VALUE);
      this.stream ||= info.stream === true;
      this.requestAttributes = info.attributes;
      this.input = info.input;
      this.system = info.system;
    } catch {
      // A body shaped unlike the API's: the call keeps what it has.
    }
  }

  /**
   * Called with the response: returns what the caller gets (a response whose body is
   * observed as it is read) and ends `call` once the response is complete.
   */
  respond(res: Response, call: ObservedCall): Response {
    const type = (res.headers.get('content-type') ?? '').toLowerCase();

    if (!res.ok || !res.body) {
      this.end(call, res.status);

      return res;
    }

    if (type.includes('text/event-stream')) {
      this.stream = true;

      const parser = new SseParser((name, data) => this.onEvent(name, data));

      return this.observe(
        res,
        call,
        (chunk) => parser.push(chunk),
        () => parser.end(),
      );
    }

    if (type.includes('json')) {
      // Decoded as each chunk passes (the caller may reuse or transfer its bytes), kept up to
      // MAX_BODY_BYTES, parsed once complete.
      const decoder = new TextDecoder();
      let text = '';
      let size = 0;

      return this.observe(
        res,
        call,
        (chunk) => {
          size += chunk.byteLength;

          if (size <= MAX_BODY_BYTES) text += decoder.decode(chunk, { stream: true });
          else text = '';
        },
        () => {
          if (size > MAX_BODY_BYTES) return;

          const body = parseJson(text + decoder.decode());

          if (body !== undefined) this.reader.response(body, this.record);
        },
      );
    }

    this.end(call, res.status);

    return res;
  }

  /**
   * The response with its body passed through `onChunk` as the caller reads it; `onDone`
   * when it ended whole. The call ends when the body ends, fails, or is cancelled (the
   * cancel reaching the server) or dropped.
   */
  private observe(
    res: Response,
    call: ObservedCall,
    onChunk: (chunk: Uint8Array) => void,
    onDone: () => void,
  ): Response {
    const body = observeStream(res.body!, onChunk, (outcome: StreamOutcome) => {
      if (outcome.kind === 'done') {
        try {
          onDone();
        } catch {
          // A body unlike the API's: the call keeps what it has.
        }
      }

      // Dropped unread: found at garbage collection, so its duration means nothing (left out
      // of the duration metrics) and it may never end before the process exits.
      if (outcome.kind === 'abandoned') call.setAttribute(ABANDONED_ATTRIBUTE, true);

      this.end(call, res.status, outcome.kind === 'error' ? outcome.error : undefined);
    });

    return withBody(res, body);
  }

  private onEvent(name: string | undefined, data: string): void {
    if (data === '[DONE]') return;

    const event = parseJson(data);

    if (event === undefined) return;

    let output: boolean;

    try {
      output = this.reader.event(name, event, this.record);
    } catch {
      // An event the reader can't take (a tool call's arguments nested too deep to
      // serialize): skipped, so the events after it in the chunk are still read and the
      // span keeps what it has.
      return;
    }

    if (output && this.firstChunkNs === undefined) this.firstChunkNs = Bun.nanoseconds();
  }

  private end(call: ObservedCall, status: number, error?: unknown): void {
    try {
      for (const [key, value] of Object.entries(this.endAttributes()))
        if (value !== undefined) call.setAttribute(key, value);

      call.name = this.spanName;
    } catch {
      // Ends the call whatever the attributes did.
    }

    // An error the provider reported in a successful response (a stream's `error` event).
    call.end(
      error === undefined
        ? { status, failed: this.record.errorType !== undefined || undefined }
        : { status, error },
    );
  }

  private endAttributes(): Attributes {
    const attributes: Attributes = bounded({
      ...this.startAttributes(),
      ...this.record.attributes(),
      'error.type': this.record.errorType,
    });

    if (this.firstChunkNs !== undefined)
      attributes['gen_ai.response.time_to_first_chunk'] = (this.firstChunkNs - this.startNs) / 1e9;

    if (this.captureLength > 0) {
      attributes['gen_ai.input.messages'] = this.content(this.input);
      attributes['gen_ai.system_instructions'] = this.content(this.system);
      attributes['gen_ai.output.messages'] = this.content(this.record.outputMessages());
    }

    return attributes;
  }

  /** Captured content as valid JSON, each text redacted and cut within the length. */
  private content(value: unknown[] | undefined): string | undefined {
    return value && value.length > 0 ? clipContent(value, this.captureLength) : undefined;
  }
}
