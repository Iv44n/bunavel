import type { ResolvedErrorTracking } from '../interfaces/error-tracking-options.interface';
import type { SpanAttributes } from '../interfaces/span-data.interface';
import {
  MAX_CHAIN_ERRORS,
  MAX_MESSAGE,
  MAX_ONE_STACK,
  MAX_STACKTRACE,
  SOURCE_CONTEXT_ATTRIBUTE,
} from './errors.constants';
import { cleanText, errorLike, errorType, safeString, type ErrorLike } from './error-shape';
import { sourceContextOf } from './source-context';

export { cleanText, errorSummary, errorType, safeString } from './error-shape';

/** Indents every line of `text` but the first by `indent`. */
function indented(text: string, indent: string): string {
  return indent ? text.replaceAll('\n', `\n${indent}`) : text;
}

/**
 * Writes an error and its causes: `Caused by:` for `cause`, `Aggregated error i of n:` (one
 * level deeper) for an AggregateError's errors. Bounded by depth, by the number of errors
 * described and by text length. An error that is its own ancestor is named `[circular]`,
 * not followed; one met again in another branch is described again.
 */
class ChainWriter {
  readonly out: string[] = [];
  /** The stacks described, top first, with their header's line count, for source context. */
  readonly stacks: Array<{ stack: string; header: string }> = [];
  private readonly ancestors = new Set<object>();
  private count = 0;
  private length = 0;

  constructor(private readonly options: ResolvedErrorTracking) {}

  private full(): boolean {
    return this.count >= MAX_CHAIN_ERRORS || this.length >= MAX_STACKTRACE;
  }

  private push(text: string): void {
    this.out.push(text);
    this.length += text.length + 1;
  }

  /**
   * One error's own text, redacted before it's cut: its stack, led by `Type: message` when
   * the stack doesn't start with it (a ZodError's stack under Bun is its name alone), or
   * that line alone without a stack.
   */
  private describe(e: ErrorLike): string {
    const header = e.message ? `${e.type}: ${e.message}` : e.type;

    if (!e.stack) return cleanText(header, MAX_ONE_STACK);

    this.stacks.push({ stack: e.stack, header });
    const text = e.stack.startsWith(header) ? e.stack : `${header}\n${e.stack}`;

    return cleanText(text, MAX_ONE_STACK);
  }

  /** The top error, then its causes. */
  write(value: object, top: ErrorLike): void {
    this.count++;
    this.push(this.describe(top));

    if (this.options.maxCauseDepth === 0) return;

    this.ancestors.add(value);
    this.causes(top, 1, '');
    this.ancestors.delete(value);
  }

  private causes(e: ErrorLike, depth: number, indent: string): void {
    if (e.hasCause && e.cause !== undefined && e.cause !== null)
      this.link(e.cause, 'Caused by: ', depth, indent);

    if (!e.errors) return;

    const limit = Math.min(e.errors.length, this.options.maxAggregateErrors);
    const inner = `${indent}  `;
    let shown = 0;

    for (; shown < limit && !this.full(); shown++)
      this.link(
        e.errors[shown],
        `Aggregated error ${shown + 1} of ${e.errors.length}: `,
        depth,
        inner,
      );

    if (e.errors.length > shown && !this.cut)
      this.push(`${inner}... ${e.errors.length - shown} more aggregated errors not shown`);
  }

  /** Set once the chain has hit its size or count bound and said so. */
  private cut = false;

  private link(value: unknown, label: string, depth: number, indent: string): void {
    if (this.full()) {
      if (!this.cut) {
        this.cut = true;
        this.out.push(`${indent}... (the rest of the chain not shown: too long)`);
      }

      return;
    }

    if (depth > this.options.maxCauseDepth) {
      this.push(`${indent}${label}... (deeper causes not shown)`);

      return;
    }

    const e = errorLike(value);

    if (!e) {
      // A thrown string, number or plain object.
      this.count++;
      this.push(`${indent}${label}${typeof value}: ${cleanText(safeString(value), MAX_ONE_STACK)}`);

      return;
    }

    const object = value as object;

    if (this.ancestors.has(object)) {
      this.push(`${indent}${label}[circular] ${e.type}: ${cleanText(e.message, 200)}`);

      return;
    }

    this.count++;
    this.push(`${indent}${label}${indented(this.describe(e), indent)}`);
    this.ancestors.add(object);
    this.causes(e, depth + 1, indent);
    this.ancestors.delete(object);
  }
}

/** The `code.*` attributes and the source lines of the top app frame of the chain's stacks. */
function addSourceContext(
  attributes: SpanAttributes,
  stacks: ChainWriter['stacks'],
  options: NonNullable<ResolvedErrorTracking['sourceContext']>,
): void {
  for (const { stack, header } of stacks) {
    const found = sourceContextOf(stack, header, options);

    if (!found) continue;

    attributes['code.file.path'] = found.top.file;
    attributes['code.line.number'] = found.top.line;
    attributes['code.column.number'] = found.top.column;

    if (found.top.functionName) attributes['code.function.name'] = found.top.functionName;

    if (found.text) attributes[SOURCE_CONTEXT_ATTRIBUTE] = found.text;

    return;
  }
}

const CUT_MARKER = '\n... (the rest of the chain not shown: too long)';

/** The stacktrace redacted, then cut to MAX_STACKTRACE with a marker saying so. */
function boundedStacktrace(text: string): string {
  const cleaned = cleanText(text, MAX_STACKTRACE + 1);

  return cleaned.length > MAX_STACKTRACE
    ? cleaned.slice(0, MAX_STACKTRACE - CUT_MARKER.length) + CUT_MARKER
    : cleaned;
}

/**
 * OpenTelemetry's `exception.*` attributes for an error: `exception.type`,
 * `exception.message` and `exception.stacktrace`, the stacktrace followed by the cause chain
 * (`Caused by: ...`). With source context on, the lines around the top app frames and that
 * frame's `code.*` attributes. Texts are redacted; nothing here throws.
 */
export function exceptionAttributes(
  error: unknown,
  options: ResolvedErrorTracking,
): SpanAttributes {
  const e = errorLike(error);

  if (!e)
    return {
      'exception.type': errorType(error),
      'exception.message': cleanText(safeString(error), MAX_MESSAGE),
    };

  // A driver's error (see redacted-errors.ts): its type and frames, no message.
  const attributes: SpanAttributes = e.redacted
    ? { 'exception.type': e.type }
    : { 'exception.type': e.type, 'exception.message': cleanText(e.message, MAX_MESSAGE) };

  try {
    const chain = new ChainWriter(options);

    chain.write(error as object, e);

    // An error with neither a stack nor causes has nothing to add to type and message.
    if (e.stack || chain.out.length > 1)
      attributes['exception.stacktrace'] = boundedStacktrace(chain.out.join('\n'));

    if (options.sourceContext) addSourceContext(attributes, chain.stacks, options.sourceContext);
  } catch {
    // Describing an error must not throw: type and message are kept.
  }

  return attributes;
}
