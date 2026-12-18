import type {
  GenAiApiReader,
  GenAiMessage,
  GenAiPart,
} from '../../interfaces/gen-ai-api-reader.interface';
import type { GenAiRecord } from '../gen-ai-record';
import {
  countUnlessOne,
  int,
  isObject,
  list,
  num,
  obj,
  outputType,
  str,
  strList,
  textPart,
  toolResponse,
} from '../utils/json-fields';

/** `.../models/gemini-2.5-flash:generateContent` (Vertex: `.../publishers/google/models/...`). */
const MODEL_PATH = /\/models\/([^/:]{1,200}):(?:stream)?generateContent$/i;

function partOf(part: unknown): GenAiPart {
  const p = obj(part);

  if (typeof p.text === 'string')
    return p.thought === true ? { type: 'reasoning', content: p.text } : textPart(p.text);

  if (isObject(p.functionCall))
    return {
      type: 'tool_call',
      id: str(p.functionCall.id),
      name: str(p.functionCall.name),
      arguments: p.functionCall.args,
    };

  if (isObject(p.functionResponse))
    return {
      type: 'tool_call_response',
      id: str(p.functionResponse.id),
      response: toolResponse(p.functionResponse.response),
    };

  if (isObject(p.inlineData)) return { type: 'blob', mime_type: str(p.inlineData.mimeType) };

  if (isObject(p.fileData)) return { type: 'file', mime_type: str(p.fileData.mimeType) };

  return { type: 'unknown' };
}

function contentOf(content: unknown): GenAiMessage {
  const c = obj(content);
  const role = str(c.role);

  return {
    role: role === 'model' ? 'assistant' : (role ?? 'user'),
    parts: list(c.parts).map(partOf),
  };
}

/**
 * One GenerateContentResponse: the whole body, or a stream chunk (usage is cumulative, so the
 * last one's counts win; text adds up).
 */
function readChunk(body: unknown, record: GenAiRecord): boolean {
  const b = obj(body);
  const u = obj(b.usageMetadata);
  const candidates = int(u.candidatesTokenCount);
  const thoughts = int(u.thoughtsTokenCount);
  let output = false;

  record.responseId = str(b.responseId) ?? record.responseId;
  record.responseModel = str(b.modelVersion) ?? record.responseModel;
  record.inputTokens = int(u.promptTokenCount) ?? record.inputTokens;
  // Output tokens include reasoning ones; Gemini counts them apart.
  record.outputTokens =
    candidates !== undefined || thoughts !== undefined
      ? (candidates ?? 0) + (thoughts ?? 0)
      : record.outputTokens;
  record.cacheReadTokens = int(u.cachedContentTokenCount) ?? record.cacheReadTokens;
  record.reasoningTokens = thoughts ?? record.reasoningTokens;

  for (const [i, candidate] of list(b.candidates).entries()) {
    const c = obj(candidate);
    const index = int(c.index) ?? i;

    record.finishAt(index, c.finishReason);

    for (const part of list(obj(c.content).parts)) {
      const p = obj(part);

      if (typeof p.text === 'string' && p.text !== '') {
        if (p.thought !== true) record.appendText(p.text, index);

        output = true;
      } else if (isObject(p.functionCall)) {
        // Arguments as text only when content is captured.
        const args = record.capture > 0 ? JSON.stringify(p.functionCall.args ?? {}) : undefined;

        record.addTool(p.functionCall.id, p.functionCall.name, args, index);
        output = true;
      }
    }
  }

  if (isObject(b.error)) record.errorType = str(b.error.status) ?? 'error';

  return output;
}

/** `models/<model>:generateContent` and `:streamGenerateContent`, on the Gemini API or Vertex AI. */
export const gemini: GenAiApiReader = {
  api: 'gemini',
  operation: 'generate_content',
  path: MODEL_PATH,

  looksLike: (body) => Array.isArray(body.contents),

  modelOf: (url) => MODEL_PATH.exec(url.pathname)?.[1],

  streamsOf: (url) => /:streamGenerateContent$/i.test(url.pathname),

  request(body, capture) {
    const g = obj(body.generationConfig);

    return {
      model: str(body.model),
      attributes: {
        'gen_ai.request.max_tokens': int(g.maxOutputTokens),
        'gen_ai.request.temperature': num(g.temperature),
        'gen_ai.request.top_p': num(g.topP),
        'gen_ai.request.top_k': int(g.topK),
        'gen_ai.request.stop_sequences': strList(g.stopSequences),
        'gen_ai.request.seed': int(g.seed),
        'gen_ai.request.frequency_penalty': num(g.frequencyPenalty),
        'gen_ai.request.presence_penalty': num(g.presencePenalty),
        'gen_ai.request.choice.count': countUnlessOne(g.candidateCount),
        'gen_ai.output.type': outputType(g.responseMimeType),
      },
      input: capture ? list(body.contents).map(contentOf) : undefined,
      system:
        capture && body.systemInstruction !== undefined
          ? contentOf(body.systemInstruction).parts
          : undefined,
    };
  },

  // Without `alt=sse`, streamGenerateContent answers a JSON array of chunks.
  response(body, record) {
    for (const chunk of Array.isArray(body) ? body : [body]) readChunk(chunk, record);
  },

  event: (_name, data, record) => readChunk(data, record),
};
