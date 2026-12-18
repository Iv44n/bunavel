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
  type Json,
  list,
  num,
  obj,
  outputType,
  str,
  strList,
  textParts,
  toolResponse,
} from '../utils/json-fields';

/** A tool call's name and arguments: a function's, or a custom tool's (`custom.input`). */
function callOf(call: Json): { name: unknown; args: unknown } {
  if (isObject(call.custom)) return { name: call.custom.name, args: call.custom.input };

  const fn = obj(call.function);

  return { name: fn.name, args: fn.arguments };
}

function toolCalls(calls: unknown): GenAiPart[] {
  return list(calls).map((call) => {
    const c = obj(call);
    const { name, args } = callOf(c);

    return { type: 'tool_call', id: str(c.id), name: str(name), arguments: args };
  });
}

/** A chat message as `{ role, parts }`: its content, tool calls, or a tool's result. */
function messageOf(message: unknown): GenAiMessage {
  const m = obj(message);
  // A legacy function result is a tool's, as Responses and tool calls have it.
  const role = m.role === 'function' ? 'tool' : (str(m.role) ?? 'user');
  // `function` and `function_call`: the deprecated function calling, before tool calls.
  const legacy = obj(m.function_call);
  const parts =
    role === 'tool'
      ? [
          {
            type: 'tool_call_response',
            id: str(m.tool_call_id),
            name: m.role === 'function' ? str(m.name) : undefined,
            response: toolResponse(m.content),
          },
        ]
      : [
          ...(m.content == null ? [] : textParts(m.content)),
          ...toolCalls(m.tool_calls),
          ...(isObject(m.function_call)
            ? [{ type: 'tool_call', name: str(legacy.name), arguments: legacy.arguments }]
            : []),
        ];

  return { role, parts };
}

/** Usage as Chat Completions (and Embeddings) report it; `prompt_tokens` includes cached ones. */
export function chatUsage(u: unknown, record: GenAiRecord): void {
  if (!isObject(u)) return;

  record.inputTokens = int(u.prompt_tokens) ?? record.inputTokens;
  record.outputTokens = int(u.completion_tokens) ?? record.outputTokens;
  record.cacheReadTokens =
    int(obj(u.prompt_tokens_details).cached_tokens) ?? record.cacheReadTokens;
  record.reasoningTokens =
    int(obj(u.completion_tokens_details).reasoning_tokens) ?? record.reasoningTokens;
}

/** Chat Completions: `POST /v1/chat/completions`, OpenAI's and every compatible server's. */
export const openaiChat: GenAiApiReader = {
  api: 'openai.chat',
  operation: 'chat',
  path: /\/chat\/completions$/,

  looksLike: (body) => typeof body.model === 'string' && Array.isArray(body.messages),

  request(body, capture) {
    return {
      model: str(body.model),
      stream: body.stream === true,
      attributes: {
        'gen_ai.request.max_tokens': int(body.max_completion_tokens) ?? int(body.max_tokens),
        'gen_ai.request.temperature': num(body.temperature),
        'gen_ai.request.top_p': num(body.top_p),
        'gen_ai.request.frequency_penalty': num(body.frequency_penalty),
        'gen_ai.request.presence_penalty': num(body.presence_penalty),
        'gen_ai.request.stop_sequences': strList(body.stop),
        'gen_ai.request.seed': int(body.seed),
        'gen_ai.request.choice.count': countUnlessOne(body.n),
        'gen_ai.request.service_tier': str(body.service_tier),
        'gen_ai.request.reasoning.level': str(body.reasoning_effort),
        'gen_ai.output.type': outputType(obj(body.response_format).type),
      },
      input: capture ? list(body.messages).map((m) => messageOf(m)) : undefined,
    };
  },

  response(body, record) {
    const b = obj(body);

    record.responseId = str(b.id);
    record.responseModel = str(b.model);
    record.serviceTier = str(b.service_tier);
    chatUsage(b.usage, record);

    const choices = list(b.choices).map(obj);

    for (const [i, c] of choices.entries()) record.finishAt(int(c.index) ?? i, c.finish_reason);

    if (isObject(b.error)) record.errorType = str(b.error.type) ?? str(b.error.code);

    if (record.capture > 0 && choices.length > 0)
      record.output = choices.map((c) => messageOf(c.message));
  },

  event(_name, data, record) {
    const d = obj(data);
    let output = false;

    record.responseId ??= str(d.id);
    record.responseModel ??= str(d.model);
    record.serviceTier = str(d.service_tier) ?? record.serviceTier;
    // Sent on the last chunk when the request asked for it (`stream_options.include_usage`).
    chatUsage(d.usage, record);

    for (const choice of list(d.choices)) {
      const c = obj(choice);
      const delta = obj(c.delta);
      // Choices (n > 1) stream interleaved: each is kept apart.
      const index = int(c.index) ?? 0;

      record.finishAt(index, c.finish_reason);

      if (typeof delta.content === 'string' && delta.content !== '') {
        record.appendText(delta.content, index);
        output = true;
      }

      if (typeof delta.refusal === 'string' && delta.refusal !== '') output = true;

      for (const call of list(delta.tool_calls)) {
        const t = obj(call);
        const { name, args } = callOf(t);

        record.appendTool(int(t.index) ?? 0, t.id, name, args, index);
        output = true;
      }

      // The deprecated function calling, streamed: one call per choice.
      if (isObject(delta.function_call)) {
        const fn = delta.function_call;

        record.appendFunctionCall(fn.name, fn.arguments, index);
        output = true;
      }
    }

    if (isObject(d.error)) record.errorType = str(d.error.type) ?? str(d.error.code);

    return output;
  },
};
