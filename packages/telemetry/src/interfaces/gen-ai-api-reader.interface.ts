import type { Attributes } from '@bunavel/core/internal';
import type { GenAiRecord } from '../gen-ai/gen-ai-record';
import type { GenAiApi } from './gen-ai-options.interface';

/** A message part, as GenAI semantic conventions shape captured content. */
export type GenAiPart = Record<string, unknown> & { type: string };

/** A captured message: `{ role, parts }`. */
export interface GenAiMessage {
  role: string;
  parts: GenAiPart[];
}

/** What a request body says. */
export interface GenAiRequestInfo {
  model?: string;
  stream?: boolean;
  /** `gen_ai.request.*` and friends. */
  attributes: Attributes;
  /** Only when content is captured. */
  input?: GenAiMessage[];
  system?: GenAiPart[];
}

/** @internal How one API's requests, responses and stream events are read. */
export interface GenAiApiReader {
  readonly api: GenAiApi;
  /** `gen_ai.operation.name`. */
  readonly operation: string;
  /** The usual path, when an endpoint names a host but no path. */
  readonly path: RegExp;
  /** Whether a body is this API's request: a match by path alone needs it. */
  looksLike(body: Record<string, unknown>): boolean;
  /** The model when the URL names it (Gemini). */
  modelOf?(url: URL): string | undefined;
  /** Whether the URL alone says the response streams (Gemini). */
  streamsOf?(url: URL): boolean;
  request(body: Record<string, unknown>, capture: boolean): GenAiRequestInfo;
  /** A whole JSON response. */
  response(body: unknown, record: GenAiRecord): void;
  /**
   * One server-sent event (its `event:` name, its parsed `data:`). True when it carried new
   * output (text, a tool call, reasoning): the first such one times `time_to_first_chunk`.
   */
  event(name: string | undefined, data: unknown, record: GenAiRecord): boolean;
}
