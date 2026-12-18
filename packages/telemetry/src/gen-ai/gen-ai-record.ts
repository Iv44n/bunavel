import type { Attributes } from '@bunavel/core/internal';
import type { GenAiMessage, GenAiPart } from '../interfaces/gen-ai-api-reader.interface';
import { CONTENT_MARGIN } from './gen-ai.constants';
import { cutString, textPart } from './utils/json-fields';

/** A tool call being streamed: its id and name arrive first, its arguments in pieces. */
interface StreamedTool {
  id?: string;
  name?: string;
  arguments: string;
  /** Cut at the limit: takes no more. */
  full: boolean;
}

/** Streamed output of one choice. */
interface StreamedChoice {
  text: string;
  /** Cut at the limit: takes no more. */
  full: boolean;
  /** By tool index within the choice. */
  tools: Map<number, StreamedTool>;
}

/** Tool calls held at most (more append to those already held, but none are added). */
const MAX_TOOLS = 128;
/** Choices held at most. */
const MAX_CHOICES = 16;
/** A tool call's id or name past this length is cut. */
const MAX_NAME = 256;
/** The tool slot of a streamed legacy `function_call`: no stream sends a negative index. */
const LEGACY_FUNCTION_INDEX = -1;

const name = (v: unknown) => (typeof v === 'string' ? cutString(v, MAX_NAME) : undefined);

/** `acc + piece` up to `keep` characters; `full` once it reached them. */
function accumulate(acc: string, piece: string, keep: number): { text: string; full: boolean } {
  const joined = acc + piece;

  return joined.length < keep
    ? { text: joined, full: false }
    : { text: joined.slice(0, keep), full: true };
}

/**
 * What a response said, filled from a JSON body or event by event from a stream: the
 * response's id and model, finish reasons, token usage and, when content is captured, the
 * output.
 */
export class GenAiRecord {
  responseId: string | undefined;
  responseModel: string | undefined;
  serviceTier: string | undefined;
  /** By choice index. */
  readonly finishReasons: string[] = [];
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  cacheReadTokens: number | undefined;
  cacheWriteTokens: number | undefined;
  reasoningTokens: number | undefined;
  /** Anthropic counts cached input apart from `input_tokens`: added for the total. */
  inputExcludesCache = false;
  /** An error the body or stream reported (`overloaded_error`). */
  errorType: string | undefined;
  /** The whole output, when a JSON body (or a stream's last event) carried it. */
  output: GenAiMessage[] | undefined;
  /** By choice index. */
  private readonly choices = new Map<number, StreamedChoice>();
  private toolCount = 0;

  /**
   * Streamed output is kept up to `capture` plus a margin, a bounded slice redacted and then
   * cut to the length when the content is recorded (see clipContent).
   */
  private readonly keep: number;

  /** `capture`: the most characters of output recorded (0: none). */
  constructor(readonly capture: number) {
    this.keep = capture === 0 ? 0 : capture + CONTENT_MARGIN;
  }

  /** A choice's finish reason; no index means choice 0, one out of range is ignored. */
  finishAt(index: unknown, reason: unknown): void {
    const i = index === undefined || index === null ? 0 : index;

    if (typeof reason !== 'string' || reason === '') return;

    if (typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < MAX_CHOICES)
      this.finishReasons[i] = reason;
  }

  private choice(index: number): StreamedChoice | undefined {
    // A choice index out of range (-1, 1e9) is ignored rather than mixed into another.
    if (!Number.isInteger(index) || index < 0 || index >= MAX_CHOICES) return undefined;

    let c = this.choices.get(index);

    if (!c && this.choices.size < MAX_CHOICES)
      this.choices.set(index, (c = { text: '', full: false, tools: new Map() }));

    return c;
  }

  /** Streamed output text of a choice, kept only when captured, up to the cap and its margin. */
  appendText(text: unknown, choice = 0): void {
    if (this.keep === 0 || typeof text !== 'string') return;

    const c = this.choice(choice);

    if (!c || c.full) return;

    ({ text: c.text, full: c.full } = accumulate(c.text, text, this.keep));
  }

  /**
   * A streamed tool call's id, name or next piece of arguments, by choice and tool index. An
   * index that isn't a non-negative integer (`-1` from a broken stream) is ignored.
   */
  appendTool(index: number, id: unknown, toolName: unknown, args: unknown, choice = 0): void {
    if (Number.isInteger(index) && index >= 0) this.putTool(index, id, toolName, args, choice);
  }

  /** A streamed legacy `function_call` (one per choice): kept apart from indexed tool calls. */
  appendFunctionCall(toolName: unknown, args: unknown, choice = 0): void {
    this.putTool(LEGACY_FUNCTION_INDEX, undefined, toolName, args, choice);
  }

  private putTool(
    index: number,
    id: unknown,
    toolName: unknown,
    args: unknown,
    choice: number,
  ): void {
    if (this.capture === 0) return;

    const c = this.choice(choice);

    if (!c) return;

    let tool = c.tools.get(index);

    if (!tool) {
      if (this.toolCount >= MAX_TOOLS) return;

      this.toolCount++;
      c.tools.set(index, (tool = { arguments: '', full: false }));
    }

    tool.id = name(id) ?? tool.id;
    tool.name = name(toolName) ?? tool.name;

    if (typeof args === 'string' && !tool.full)
      ({ text: tool.arguments, full: tool.full } = accumulate(tool.arguments, args, this.keep));
  }

  /** A tool call that arrived whole (Gemini streams them so). */
  addTool(id: unknown, toolName: unknown, args: unknown, choice = 0): void {
    this.appendTool(this.choice(choice)?.tools.size ?? 0, id, toolName, args, choice);
  }

  /**
   * The output: the whole one if a body carried it, else what the stream added up to, one
   * message per choice.
   */
  outputMessages(): GenAiMessage[] | undefined {
    if (this.output) return this.output;

    const out: GenAiMessage[] = [];

    for (const [, c] of [...this.choices].sort(([a], [b]) => a - b)) {
      const parts: GenAiPart[] = c.text ? [textPart(c.text)] : [];

      for (const tool of c.tools.values())
        parts.push({ type: 'tool_call', id: tool.id, name: tool.name, arguments: tool.arguments });

      if (parts.length > 0) out.push({ role: 'assistant', parts });
    }

    return out.length > 0 ? out : undefined;
  }

  attributes(): Attributes {
    const positive = (n: number | undefined) => (n !== undefined && n > 0 ? n : undefined);
    const input =
      this.inputExcludesCache && this.inputTokens !== undefined
        ? this.inputTokens + (this.cacheReadTokens ?? 0) + (this.cacheWriteTokens ?? 0)
        : this.inputTokens;
    const reasons = this.finishReasons.filter(Boolean);

    return {
      'gen_ai.response.id': this.responseId,
      'gen_ai.response.model': this.responseModel,
      'gen_ai.response.finish_reasons': reasons.length > 0 ? reasons : undefined,
      'gen_ai.response.service_tier': this.serviceTier,
      'gen_ai.usage.input_tokens': input,
      'gen_ai.usage.output_tokens': this.outputTokens,
      'gen_ai.usage.cache_read.input_tokens': positive(this.cacheReadTokens),
      'gen_ai.usage.cache_write.input_tokens': positive(this.cacheWriteTokens),
      'gen_ai.usage.reasoning.output_tokens': positive(this.reasoningTokens),
    };
  }
}
