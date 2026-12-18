import type { GenAiApiReader } from '../../interfaces/gen-ai-api-reader.interface';
import { int, isObject, obj, str } from '../utils/json-fields';
import { chatUsage } from './openai-chat';

/** Embeddings: `POST /v1/embeddings`. Inputs are never captured. */
export const openaiEmbeddings: GenAiApiReader = {
  api: 'openai.embeddings',
  operation: 'embeddings',
  path: /\/embeddings$/,

  looksLike: (body) => typeof body.model === 'string' && body.input !== undefined,

  request(body) {
    const format = str(body.encoding_format);

    return {
      model: str(body.model),
      attributes: {
        'gen_ai.embeddings.dimension.count': int(body.dimensions),
        'gen_ai.request.encoding_formats': format ? [format] : undefined,
      },
    };
  },

  response(body, record) {
    const b = obj(body);

    record.responseModel = str(b.model);
    chatUsage(b.usage, record);

    if (isObject(b.error)) record.errorType = str(b.error.type) ?? str(b.error.code);
  },

  event: () => false,
};
