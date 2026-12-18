import { isSecretKey } from '@bunavel/core/internal';
import { MAX_BODY_BYTES } from '../gen-ai.constants';
import { type Budget, clipText, jsonLength, redact } from './clip-text';
import { isObject } from './json-fields';

/** Short strings (a role, a type, an id) are kept whole, ahead of long text. */
const SHORT = 64;
/** How far past the budget the clipped JSON may go (short values kept whole), and no further. */
const SLACK = 256;
/**
 * Levels below the attribute's root (its list of messages or parts) at which an object, an
 * array or JSON text is `…`: a message's tool arguments sit 4 down, each JSON text layer is one.
 */
const MAX_DEPTH = 16;

/** A message (or part list holder) that had parts and kept none: left out. */
const lostItsParts = (before: unknown, after: unknown): boolean =>
  isObject(before) &&
  Array.isArray(before.parts) &&
  before.parts.length > 0 &&
  !(isObject(after) && Array.isArray(after.parts) && after.parts.length > 0);

/**
 * Whether text starts like a JSON object, array or string (text JSON-encoded twice): its first
 * non-space character (`\s` covers a BOM and NBSP), found before anything is copied.
 */
function looksLikeJson(v: string): boolean {
  const first = v[v.search(/\S/)];

  return first === '{' || first === '[' || first === '"';
}

/**
 * The value JSON text holds, when it holds an object or array, or a string that itself looks
 * like JSON (text encoded twice, walked again a level down); else the text itself. Leading
 * whitespace, a BOM or NBSP is allowed. Each string is parsed whole (up to MAX_BODY_BYTES, a
 * body's own bound); the parsed value is then re-serialized, so big integers are rounded and
 * out-of-range numbers (1e400) become null.
 */
function parsedText(v: string): unknown {
  if (looksLikeJson(v) && v.length <= MAX_BODY_BYTES) {
    try {
      const parsed = JSON.parse(v.trim()) as unknown;

      // A quoted plain string (`"hello"`) stays the text it was.
      return typeof parsed === 'string' && !looksLikeJson(parsed) ? v : parsed;
    } catch {
      // Not JSON: text.
    }
  }

  return v;
}

/**
 * A short value and its JSON cost, or undefined for a long one (or, inside a tool value, a
 * string that may hold JSON: it is walked in the second pass).
 */
function shortValue(v: unknown, inTool: boolean): { value: unknown; cost: number } | undefined {
  if (typeof v === 'number' || typeof v === 'boolean') return { value: v, cost: String(v).length };

  if (typeof v === 'string' && v.length <= SHORT) {
    if (inTool && looksLikeJson(v)) return undefined;

    // A short value (role, type, an id) is redacted, never cut.
    const value = redact(v, inTool);

    return { value, cost: jsonLength(value) };
  }

  return undefined;
}

/**
 * `inTool`: inside a tool's arguments or result, where any string holding a JSON object or
 * array (OpenAI's arguments, a Gemini `response.output`, an MCP `content[].text`), or such
 * text JSON-encoded again, is walked as the value it holds, so secret keys inside it are
 * seen; text that doesn't parse (cut at the capture limit) has its escaped pairs redacted too.
 * `depth` counts levels from the attribute's root, each layer of JSON text included.
 */
function clip(v: unknown, budget: Budget, depth: number, inTool = false): unknown {
  if (typeof v === 'string') {
    if (inTool && looksLikeJson(v)) {
      // Past the depth limit JSON text is replaced, like an object would be: unwalked, its
      // secret keys couldn't be seen.
      if (depth >= MAX_DEPTH) {
        budget.left -= 3;

        return '…';
      }

      const parsed = parsedText(v);

      if (parsed !== v) return clip(parsed, budget, depth + 1, true);
    }

    if (v.length > SHORT) return clipText(v, budget, inTool);

    const out = redact(v, inTool);
    const cost = jsonLength(out);

    // A short string (an array item) past the slack is cut like a long one: escaped control
    // characters can make 64 characters cost several hundred.
    if (budget.left - cost < -SLACK) return clipText(out, budget, inTool);

    budget.left -= cost;

    return out;
  }

  if (typeof v !== 'object' || v === null) {
    const out = typeof v === 'number' || typeof v === 'boolean' ? v : null;

    budget.left -= String(out).length;

    return out;
  }

  // Brackets.
  budget.left -= 2;

  if (depth >= MAX_DEPTH) {
    // `"…"` is one character longer than the brackets.
    budget.left -= 1;

    return '…';
  }

  if (Array.isArray(v)) {
    const out: unknown[] = [];

    for (const item of v) {
      // A comma, and the item's own syntax, at least.
      if (budget.left <= 2) break;

      budget.left -= 1;

      const clipped = clip(item, budget, depth + 1, inTool);

      if (lostItsParts(item, clipped)) break;

      out.push(clipped);
    }

    return out;
  }

  // Short values first (role and type survive a cut), then the rest; the keys
  // keep their order. A value under a secret key (`password`, `api_key`) is redacted whole,
  // at any depth: tool arguments and results are objects whose strings alone wouldn't show
  // it. A key longer than SHORT is left out (with its value), a short one redacted like a value.
  const record = v as Record<string, unknown>;
  const tool = record.type === 'tool_call' || record.type === 'tool_call_response';
  const isToolValue = (key: string) => tool && (key === 'arguments' || key === 'response');
  const entries = Object.entries(record).filter(
    ([key, value]) => value !== undefined && key.length <= SHORT,
  );
  const kept = new Map<string, [string, unknown]>();

  for (const [key, value] of entries) {
    if (isToolValue(key)) continue;

    const short = isSecretKey(key) ? { value: '[redacted]', cost: 12 } : shortValue(value, inTool);

    if (!short) continue;

    const label = redact(key);
    // Quotes, colon and comma.
    const cost = jsonLength(label) + 2 + short.cost;

    // Past the slack, the rest of a large object's short values are left out (the second
    // pass then stops as soon as the budget is out).
    if (budget.left - cost < -SLACK) break;

    budget.left -= cost;
    kept.set(key, [label, short.value]);
  }

  for (const [key, value] of entries) {
    if (budget.left <= 0) break;

    if (kept.has(key)) continue;

    // A short value the first pass didn't keep is past the slack: not added whole here.
    if (
      !isSecretKey(key) &&
      !isToolValue(key) &&
      (typeof value === 'number' ||
        typeof value === 'boolean' ||
        (typeof value === 'string' && value.length <= SHORT && !(inTool && looksLikeJson(value))))
    )
      continue;

    const label = redact(key);
    const cost = jsonLength(label) + 2;

    // The key itself must fit, its value then cut to what is left. A secret key's value is
    // redacted here too: the first pass may have stopped before reaching it.
    if (budget.left - cost <= 0) continue;

    budget.left -= cost;

    if (isSecretKey(key)) {
      budget.left -= 12;
      kept.set(key, [label, '[redacted]']);
    } else {
      kept.set(key, [label, clip(value, budget, depth + 1, inTool || isToolValue(key))]);
    }
  }

  // No prototype: a `__proto__` key is kept as a key, not taken as the prototype.
  const out = Object.create(null) as Record<string, unknown>;

  for (const [key] of entries) {
    const entry = kept.get(key);

    if (entry) out[entry[0]] = entry[1];
  }

  return out;
}

/**
 * Captured content as JSON that stays valid and is at most `max` + 256 (SLACK) characters
 * long, counted in UTF-16 units with syntax and escapes included: each text is clipped, with
 * the logger's credential patterns redacted from a bounded slice of it; values under secret
 * keys are redacted in tool arguments and results (objects, and JSON text anywhere in them,
 * also when encoded twice, or cut so it no longer parses); items past the budget are left out (a message whose parts didn't
 * fit with it). Objects, arrays and JSON text 16 or more levels below the root are replaced
 * by `…`. Undefined when nothing fit. Not a security boundary: other secrets or personal data
 * in the content are recorded as they are.
 */
export function clipContent(value: readonly unknown[], max: number): string | undefined {
  const out = clip(value, { left: max }, 0);

  return Array.isArray(out) && out.length > 0 ? JSON.stringify(out) : undefined;
}
