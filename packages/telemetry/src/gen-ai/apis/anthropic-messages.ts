import type {
  GenAiApiReader,
  GenAiMessage,
  GenAiPart,
} from '../../interfaces/gen-ai-api-reader.interface';
import type { GenAiRecord } from '../gen-ai-record';
import {
  int,
  isObject,
  list,
  num,
  obj,
  str,
  strList,
  textPart,
  textParts,
  toolResponse,
} from '../utils/json-fields';

/** A content block as a part: text, a tool call or its result, reasoning; others by type. */
function partOf(block: unknown): GenAiPart {
  if (typeof block === 'string') return textPart(block);

  const b = obj(block);

  switch (b.type) {
    case 'text':
      return textPart(typeof b.text === 'string' ? b.text : '');
    case 'tool_use':
      return { type: 'tool_call', id: str(b.id), name: str(b.name), arguments: b.input };
    case 'tool_result':
      return {
        type: 'tool_call_response',
        id: str(b.tool_use_id),
        response: toolResponse(b.content),
      };
    case 'thinking':
      return { type: 'reasoning', content: str(b.thinking) };
    default:
      return { type: str(b.type) ?? 'unknown' };
  }
}

function messageOf(message: unknown): GenAiMessage {
  const m = obj(message);
  const content = m.content;

  return {
    role: str(m.role) ?? 'user',
    parts: typeof content === 'string' ? [textPart(content)] : list(content).map(partOf),
  };
}

function usage(u: unknown, record: GenAiRecord): void {
  if (!isObject(u)) return;

  record.inputExcludesCache = true;
  record.inputTokens = int(u.input_tokens) ?? record.inputTokens;
  record.outputTokens = int(u.output_tokens) ?? record.outputTokens;
  record.cacheReadTokens = int(u.cache_read_input_tokens) ?? record.cacheReadTokens;
  record.cacheWriteTokens = int(u.cache_creation_input_tokens) ?? record.cacheWriteTokens;
}

/** The Messages API: `POST /v1/messages`. */
export const anthropicMessages: GenAiApiReader = {
  api: 'anthropic.messages',
  operation: 'chat',
  path: /\/v1\/messages$/,

  looksLike: (body) => typeof body.model === 'string' && Array.isArray(body.messages),

  request(body, capture) {
    return {
      model: str(body.model),
      stream: body.stream === true,
      attributes: {
        'gen_ai.request.max_tokens': int(body.max_tokens),
        'gen_ai.request.temperature': num(body.temperature),
        'gen_ai.request.top_p': num(body.top_p),
        'gen_ai.request.top_k': int(body.top_k),
        'gen_ai.request.stop_sequences': strList(body.stop_sequences),
        'gen_ai.request.service_tier': str(body.service_tier),
      },
      input: capture ? list(body.messages).map(messageOf) : undefined,
      system: capture && body.system !== undefined ? textParts(body.system) : undefined,
    };
  },

  response(body, record) {
    const b = obj(body);

    record.responseId = str(b.id);
    record.responseModel = str(b.model);
    record.finishAt(0, b.stop_reason);
    usage(b.usage, record);

    if (isObject(b.error)) record.errorType = str(b.error.type);

    if (record.capture > 0 && Array.isArray(b.content))
      record.output = [
        {
          role: 'assistant',
          parts: b.content.map(partOf),
        },
      ];
  },

  event(name, data, record) {
    const d = obj(data);

    switch (str(d.type) ?? name) {
      case 'message_start': {
        const m = obj(d.message);

        record.responseId = str(m.id);
        record.responseModel = str(m.model);
        usage(m.usage, record);

        return false;
      }

      case 'content_block_start': {
        const block = obj(d.content_block);

        if (block.type === 'tool_use')
          record.appendTool(int(d.index) ?? 0, block.id, block.name, '');

        return false;
      }

      case 'content_block_delta': {
        const delta = obj(d.delta);

        if (delta.type === 'text_delta') record.appendText(delta.text);
        else if (delta.type === 'input_json_delta')
          record.appendTool(int(d.index) ?? 0, undefined, undefined, delta.partial_json);
        else if (delta.type !== 'thinking_delta') return false;

        return true;
      }

      case 'message_delta':
        record.finishAt(0, obj(d.delta).stop_reason);
        usage(d.usage, record);

        return false;
      case 'error':
        record.errorType = str(obj(d.error).type) ?? 'error';

        return false;
      default:
        return false;
    }
  },
};
