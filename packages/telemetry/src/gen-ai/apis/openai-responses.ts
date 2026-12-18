import type {
  GenAiApiReader,
  GenAiMessage,
  GenAiPart,
} from '../../interfaces/gen-ai-api-reader.interface';
import type { GenAiRecord } from '../gen-ai-record';
import {
  int,
  isObject,
  type Json,
  list,
  num,
  obj,
  outputType,
  str,
  textPart,
  textParts,
  toolResponse,
} from '../utils/json-fields';

/**
 * A function call item, or a custom tool call (free-form `input` in place of JSON
 * `arguments`), as a `tool_call` part; undefined for any other item.
 */
function toolCallOf(i: Json): GenAiPart | undefined {
  if (i.type === 'function_call')
    return { type: 'tool_call', id: str(i.call_id), name: str(i.name), arguments: i.arguments };

  if (i.type === 'custom_tool_call')
    return { type: 'tool_call', id: str(i.call_id), name: str(i.name), arguments: i.input };

  return undefined;
}

/**
 * An input item: a message, a function or custom tool call, or a call's output. Other items
 * (reasoning, MCP calls, references) are left out, not made into messages.
 */
function inputOf(item: unknown): GenAiMessage | undefined {
  const i = obj(item);
  const call = toolCallOf(i);

  if (call) return { role: 'assistant', parts: [call] };

  switch (i.type) {
    case 'function_call_output':
    case 'custom_tool_call_output':
      return {
        role: 'tool',
        parts: [
          { type: 'tool_call_response', id: str(i.call_id), response: toolResponse(i.output) },
        ],
      };
    case undefined:
    case 'message':
      return { role: str(i.role) ?? 'user', parts: textParts(i.content) };
    default:
      return undefined;
  }
}

/** The output items: message text, function and custom tool calls; others by type. */
function outputParts(output: unknown): GenAiPart[] {
  const parts: GenAiPart[] = [];

  for (const item of list(output)) {
    const i = obj(item);
    const call = toolCallOf(i);

    if (i.type === 'message') parts.push(...textParts(i.content));
    else if (call) parts.push(call);
    else parts.push({ type: str(i.type) ?? 'unknown' });
  }

  return parts;
}

/** A whole response object: the JSON body, or a stream's `response.completed` event's. */
function readResponse(body: unknown, record: GenAiRecord): void {
  const b = obj(body);
  const status = str(b.status);
  // A finish reason only once it finished (`created` and `in_progress` events carry one too).
  const reason =
    status === 'incomplete'
      ? (str(obj(b.incomplete_details).reason) ?? status)
      : status === 'in_progress' || status === 'queued'
        ? undefined
        : status;
  const u = obj(b.usage);

  record.responseId = str(b.id) ?? record.responseId;
  record.responseModel = str(b.model) ?? record.responseModel;
  record.serviceTier = str(b.service_tier) ?? record.serviceTier;
  record.finishAt(0, reason);
  record.inputTokens = int(u.input_tokens) ?? record.inputTokens;
  record.outputTokens = int(u.output_tokens) ?? record.outputTokens;
  record.cacheReadTokens = int(obj(u.input_tokens_details).cached_tokens) ?? record.cacheReadTokens;
  record.reasoningTokens =
    int(obj(u.output_tokens_details).reasoning_tokens) ?? record.reasoningTokens;

  if (isObject(b.error)) record.errorType = str(b.error.code) ?? str(b.error.type);

  if (record.capture > 0 && Array.isArray(b.output) && b.output.length > 0)
    record.output = [{ role: 'assistant', parts: outputParts(b.output) }];
}

/** The Responses API: `POST /v1/responses`. */
export const openaiResponses: GenAiApiReader = {
  api: 'openai.responses',
  operation: 'chat',
  path: /\/responses$/,

  looksLike: (body) =>
    typeof body.model === 'string' && (typeof body.input === 'string' || Array.isArray(body.input)),

  request(body, capture) {
    const input = body.input;

    return {
      model: str(body.model),
      stream: body.stream === true,
      attributes: {
        'gen_ai.request.max_tokens': int(body.max_output_tokens),
        'gen_ai.request.temperature': num(body.temperature),
        'gen_ai.request.top_p': num(body.top_p),
        'gen_ai.request.service_tier': str(body.service_tier),
        'gen_ai.request.previous_response.id': str(body.previous_response_id),
        'gen_ai.request.reasoning.level': str(obj(body.reasoning).effort),
        'gen_ai.output.type': outputType(obj(obj(body.text).format).type),
      },
      input: capture
        ? typeof input === 'string'
          ? [{ role: 'user', parts: [textPart(input)] }]
          : list(input)
              .map(inputOf)
              .filter((m): m is GenAiMessage => m !== undefined)
        : undefined,
      system:
        capture && typeof body.instructions === 'string'
          ? [textPart(body.instructions)]
          : undefined,
    };
  },

  response: readResponse,

  event(name, data, record) {
    const d = obj(data);

    switch (str(d.type) ?? name) {
      case 'response.created':
      case 'response.in_progress':
      case 'response.completed':
      case 'response.incomplete':
      case 'response.failed':
        readResponse(d.response, record);

        return false;
      case 'response.output_text.delta':
        record.appendText(d.delta);

        return true;
      case 'response.function_call_arguments.delta':
      case 'response.custom_tool_call_input.delta':
      case 'response.refusal.delta':
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta':
        return true;
      case 'error':
        record.errorType = str(d.code) ?? 'error';

        return false;
      default:
        return false;
    }
  },
};
