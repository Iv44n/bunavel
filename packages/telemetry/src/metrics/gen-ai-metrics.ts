import type { Attributes } from '@bunavel/core/internal';
import {
  GEN_AI_DURATION_BOUNDARIES,
  INFERENCE_OPERATIONS,
  TOKEN_BOUNDARIES,
} from '../gen-ai/gen-ai.constants';
import type { MetricAttributes } from '../interfaces/metric-data.interface';
import type { Metrics } from './metrics';

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const count = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;

/** Token counters: the span attribute each adds up, whether it is split by modality, its description. */
const USAGE_COUNTERS: Array<
  [metric: string, attribute: string, modality: boolean, description: string]
> = [
  [
    'gen_ai.client.inference.usage.input_tokens',
    'gen_ai.usage.input_tokens',
    true,
    'Input (prompt) tokens used, cached ones included.',
  ],
  [
    'gen_ai.client.inference.usage.output_tokens',
    'gen_ai.usage.output_tokens',
    true,
    'Output (completion) tokens used, reasoning ones included.',
  ],
  [
    'gen_ai.client.inference.usage.cache_read.input_tokens',
    'gen_ai.usage.cache_read.input_tokens',
    true,
    'Input tokens served from a provider-managed cache.',
  ],
  [
    'gen_ai.client.inference.usage.cache_write.input_tokens',
    'gen_ai.usage.cache_write.input_tokens',
    true,
    'Input tokens written to a provider-managed cache.',
  ],
  [
    'gen_ai.client.inference.usage.reasoning.output_tokens',
    'gen_ai.usage.reasoning.output_tokens',
    false,
    'Output tokens used for reasoning.',
  ],
];

/**
 * GenAI semantic conventions' client metrics, for fetch() calls recognized as LLM calls:
 * duration and tokens per operation (histograms), and tokens added up (counters).
 * Instruments are made on the first LLM call, so an app that makes none exports none.
 */
export class GenAiMetrics {
  constructor(private readonly metrics: Metrics) {}

  /** `seconds` undefined: no duration recorded (a response dropped unread). */
  record(a: Attributes, seconds: number | undefined, errorType: string | undefined): void {
    const operation = str(a['gen_ai.operation.name']);

    if (!operation) return;

    const attributes: MetricAttributes = {
      'gen_ai.operation.name': operation,
      'gen_ai.provider.name': str(a['gen_ai.provider.name']),
      'gen_ai.request.model': str(a['gen_ai.request.model']),
      'gen_ai.response.model': str(a['gen_ai.response.model']),
      'server.address': str(a['server.address']),
      'server.port': typeof a['server.port'] === 'number' ? a['server.port'] : undefined,
      'error.type': errorType,
    };
    // Token histograms only with known usage: a response without it (an error, a stream
    // without a usage event, a body dropped unread) records none rather than a 0 that
    // would read as an empty call.
    const input = count(a['gen_ai.usage.input_tokens']);
    const output = count(a['gen_ai.usage.output_tokens']);
    const m = this.metrics;

    if (operation === 'embeddings') {
      if (seconds !== undefined)
        this.duration(
          'gen_ai.client.embeddings.duration',
          'GenAI embeddings operation duration.',
        ).record(seconds, attributes);

      if (input !== undefined)
        this.tokens(
          'gen_ai.client.embeddings.operation.input_tokens',
          'Input tokens used per embeddings operation.',
        ).record(input, attributes);

      return;
    }

    if (!INFERENCE_OPERATIONS.has(operation)) return;

    if (seconds !== undefined)
      this.duration(
        'gen_ai.client.inference.duration',
        'GenAI client inference operation duration.',
      ).record(seconds, attributes);

    if (input !== undefined)
      this.tokens(
        'gen_ai.client.inference.operation.input_tokens',
        'Input (prompt) tokens used per inference operation.',
      ).record(input, attributes);

    if (output !== undefined)
      this.tokens(
        'gen_ai.client.inference.operation.output_tokens',
        'Output (completion) tokens used per inference operation.',
      ).record(output, attributes);

    for (const [name, attribute, modality, description] of USAGE_COUNTERS) {
      const n = count(a[attribute]);

      // Only known, positive counts. The modality isn't read from responses: `unknown`.
      if (n === undefined || n === 0) continue;

      m.counter(name, { unit: '{token}', description }).add(
        n,
        modality ? { ...attributes, 'gen_ai.token.modality': 'unknown' } : attributes,
      );
    }
  }

  private duration(name: string, description: string) {
    return this.metrics.histogram(name, {
      unit: 's',
      description,
      boundaries: GEN_AI_DURATION_BOUNDARIES,
    });
  }

  private tokens(name: string, description: string) {
    return this.metrics.histogram(name, {
      unit: '{token}',
      description,
      boundaries: TOKEN_BOUNDARIES,
    });
  }
}
