/**
 * The request and response shapes GenAI recognition reads: Anthropic Messages, OpenAI Chat
 * Completions, Responses and Embeddings (also spoken by most OpenAI-compatible servers), and
 * Gemini's `generateContent` / `streamGenerateContent`.
 */
export type GenAiApi =
  'anthropic.messages' | 'openai.chat' | 'openai.responses' | 'openai.embeddings' | 'gemini';

/** An LLM endpoint of your own: a gateway, a self-hosted model server, a provider not built in. */
export interface GenAiEndpoint {
  /**
   * The hostname: exact (`llm.internal`), a suffix (`*.example.com`, the bare domain included),
   * or a RegExp tested against it. Omitted: any host.
   */
  host?: string | RegExp;
  /**
   * The path: a string the pathname ends with, or a RegExp tested against it. Omitted: the
   * API's usual path (`/chat/completions`, `/v1/messages`, `/responses`, `/embeddings`,
   * `models/<model>:generateContent`).
   */
  path?: string | RegExp;
  /** Further check on the whole URL, after `host` and `path` matched. */
  match?: (url: URL) => boolean;
  /** `gen_ai.provider.name`: `openai`, `anthropic`, `ollama`, `my_gateway`... */
  provider: string;
  /** The shape of its requests and responses. */
  api: GenAiApi;
}

export interface GenAiOptions {
  /** Default true. */
  enabled?: boolean;
  /** Your endpoints, checked before the built-in ones. */
  endpoints?: GenAiEndpoint[];
  /**
   * Recognize an LLM call on any host by its path alone (`/v1/chat/completions`,
   * `/v1/messages`, `/v1/responses`, `/v1/embeddings`, `:generateContent`), as served by
   * OpenAI-compatible servers. Default true.
   */
  matchByPath?: boolean;
  /**
   * Record prompts and completions (`gen_ai.input.messages`, `gen_ai.system_instructions`,
   * `gen_ai.output.messages`), close to as they are: each at most `maxLength` + 256 characters
   * of JSON (default 8192, at least 256), with only common credential patterns redacted (and
   * secret-named keys in tool arguments). Not a security boundary: leave it off where prompts
   * or responses may hold secrets or personal data. Default: on when OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT is
   * `SPAN_ONLY` or `SPAN_AND_EVENT`; when it is unset or unknown, when the older
   * OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT is `true` (or one of those); else off.
   */
  captureContent?: boolean | { maxLength?: number };
}
