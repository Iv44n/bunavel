import type { GenAiApiReader } from '../interfaces/gen-ai-api-reader.interface';
import type { GenAiApi, GenAiEndpoint } from '../interfaces/gen-ai-options.interface';
import { anthropicMessages } from './apis/anthropic-messages';
import { gemini } from './apis/gemini';
import { openaiChat } from './apis/openai-chat';
import { openaiEmbeddings } from './apis/openai-embeddings';
import { openaiResponses } from './apis/openai-responses';

export const GEN_AI_READERS: Readonly<Record<GenAiApi, GenAiApiReader>> = {
  'anthropic.messages': anthropicMessages,
  'openai.chat': openaiChat,
  'openai.responses': openaiResponses,
  'openai.embeddings': openaiEmbeddings,
  gemini,
};

/**
 * Known providers' hosts, checked after the app's own endpoints: the provider comes from the
 * host, then the API from the path (any of them: Groq serves `/openai/v1/responses`, DeepSeek
 * `/anthropic/v1/messages`, Vertex AI both Gemini and `.../openapi/chat/completions`).
 */
export const BUILT_IN_HOSTS: Array<[host: string | RegExp, provider: string]> = [
  ['api.anthropic.com', 'anthropic'],
  ['api.openai.com', 'openai'],
  ['*.openai.azure.com', 'azure.ai.openai'],
  ['*.cognitiveservices.azure.com', 'azure.ai.openai'],
  ['*.services.ai.azure.com', 'azure.ai.inference'],
  ['generativelanguage.googleapis.com', 'gcp.gemini'],
  // `aiplatform.googleapis.com`, `us-central1-aiplatform.googleapis.com`.
  [/(?:^|[.-])aiplatform\.googleapis\.com$/, 'gcp.vertex_ai'],
  ['api.groq.com', 'groq'],
  ['api.deepseek.com', 'deepseek'],
  ['api.x.ai', 'x_ai'],
  ['api.mistral.ai', 'mistral'],
  ['api.perplexity.ai', 'perplexity'],
  ['api.moonshot.ai', 'moonshot_ai'],
];

/**
 * Any host, by path alone (`matchByPath`): OpenAI-compatible servers (vLLM, Ollama, LiteLLM,
 * llama.cpp) and gateways. Only a request whose body looks like the API's counts (other
 * services use these paths too). The provider is the API's flavour, the best that can be known.
 */
export const PATH_ENDPOINTS: GenAiEndpoint[] = [
  { path: /\/chat\/completions$/, provider: 'openai', api: 'openai.chat' },
  { path: /\/v1\/responses$/, provider: 'openai', api: 'openai.responses' },
  { path: /\/v1\/embeddings$/, provider: 'openai', api: 'openai.embeddings' },
  { provider: 'anthropic', api: 'anthropic.messages' },
  { provider: 'gcp.gen_ai', api: 'gemini' },
];

/** Set on an LLM call whose response body was dropped unread (ended at garbage collection). */
export const ABANDONED_ATTRIBUTE = 'bunavel.response.abandoned';

/** Bodies past this many bytes (request or response) aren't read. */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** One server-sent event past this many characters is skipped. */
export const MAX_EVENT_CHARS = 1024 * 1024;

/** Text read past the content budget before redacting: the slice redacted, then cut to the budget. */
export const CONTENT_MARGIN = 512;

/** The smallest `captureContent.maxLength`: below it, structure alone would fill the budget. */
export const MIN_CONTENT_LENGTH = 256;

/** Characters kept per captured content attribute, by default. */
export const DEFAULT_CONTENT_LENGTH = 8192;

/** Operations whose metrics are `gen_ai.client.inference.*`. */
export const INFERENCE_OPERATIONS = new Set(['chat', 'generate_content', 'text_completion']);

/** Bucket boundaries GenAI semantic conventions advise for token counts. */
export const TOKEN_BOUNDARIES = [
  1, 4, 16, 64, 256, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864,
];

/** Bucket boundaries GenAI semantic conventions advise for operation durations (s). */
export const GEN_AI_DURATION_BOUNDARIES = [
  0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60,
];
