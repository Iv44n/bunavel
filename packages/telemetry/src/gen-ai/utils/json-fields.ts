import type { GenAiPart } from '../../interfaces/gen-ai-api-reader.interface';

/** Readers for untrusted JSON: each returns undefined for a value of the wrong type. */
export type Json = Record<string, unknown>;

export const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const obj = (v: unknown): Json => (isObject(v) ? v : {});

export const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : undefined;

export const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

export const int = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isSafeInteger(v) ? v : undefined;

export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A string, or the strings of an array (`stop: "x"` or `stop: ["x", "y"]`). */
export function strList(v: unknown): string[] | undefined {
  if (typeof v === 'string') return [v];

  if (!Array.isArray(v)) return undefined;

  const out = v.filter((s): s is string => typeof s === 'string');

  return out.length > 0 ? out : undefined;
}

/** `choice.count` is recorded only when it isn't 1. */
export const countUnlessOne = (v: unknown): number | undefined => {
  const n = int(v);

  return n === 1 ? undefined : n;
};

/** A structured output format as `gen_ai.output.type`: `json` or `text`. */
export function outputType(format: unknown): string | undefined {
  if (format === 'json_object' || format === 'json_schema' || format === 'application/json')
    return 'json';

  if (format === 'text' || format === 'text/plain') return 'text';

  return undefined;
}

/**
 * A tool's result as captured: a string as is, a list of blocks as parts (text kept, images
 * and files by type only), a JSON object as is (cut with the rest of the content).
 */
export function toolResponse(v: unknown): unknown {
  return Array.isArray(v) ? textParts(v) : v;
}

/** `s` cut to at most `n` UTF-16 units, never between the halves of a surrogate pair. */
export function cutString(s: string, n: number): string {
  if (s.length <= n) return s;

  const c = s.charCodeAt(n - 1);

  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
}

export const textPart = (content: string): GenAiPart => ({ type: 'text', content });

/**
 * Content given as a string or a list of `{ type: 'text', text }` blocks (any `*text` type:
 * `input_text`, `output_text`), as parts. Other blocks keep only their type: images and files
 * are never copied.
 */
export function textParts(content: unknown): GenAiPart[] {
  if (typeof content === 'string') return [textPart(content)];

  return list(content).map((block) => {
    const b = obj(block);
    const type = str(b.type) ?? 'unknown';

    return type.endsWith('text') && typeof b.text === 'string'
      ? textPart(b.text)
      : { type: type === 'thinking' ? 'reasoning' : type };
  });
}
