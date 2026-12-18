import { MAX_SOURCE_LINE } from './errors.constants';
import { redactCode, redactLiterals, type RedactedLine } from './source-redact';
import { scanLiterals, type TemplateStack } from './source-scan';

/** Lines read above the window for a private key block opened there. */
const KEY_LOOKBACK = 200;

/** Lines a private key block runs at most (a 4096-bit RSA key is about 50). */
const MAX_KEY_BLOCK = 100;

/** A private key block's header line. */
const KEY_HEADER = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/;

/** Characters read for nesting per error, at most (the reading is kept and goes on). */
const SCAN_BUDGET_CHARS = 1024 * 1024;

/** A line longer than this isn't read: it, and the lines after it, are in doubt. */
const MAX_SCANNED_LINE = 64 * 1024;

/** Characters of redacted lines kept, all files together (within the source cache's 32 MB). */
const REDACTED_CACHE_CHARS = 8 * 1024 * 1024;

/**
 * Files that can't hold JSX: Bun reads JSX in `.js`, `.jsx` and `.tsx`, not in these. Any
 * other name (a source map's source without an extension, say) may hold JSX.
 */
const NO_JSX_FILE = /\.(?:[cm]?ts|[cm]js)$/;

/** A `<` that may open a JSX tag or fragment (`<p`, `</`, `<>`, a `<` ending the line). */
const MAY_OPEN_TAG = /<\s*(?:[\p{ID_Start}_$/>]|$)/u;

/** Characters on each side of a cut window that the credential patterns also read. */
const CUT_MARGIN = 512;

/** Marks the frame's column through the credential patterns (which change lengths). */
const SENTINEL = '\u0000';

/**
 * The lines of the window inside a PEM private key block (its body spans lines). A header
 * closed by a quote on its own line is a string mentioning a key, not a block.
 */
function privateKeyLines(lines: string[], first: number, last: number): Set<number> {
  const inside = new Set<number>();
  let openedAt = 0;

  for (let n = Math.max(1, first - KEY_LOOKBACK); n <= last; n++) {
    const line = lines[n - 1]!;
    const header = KEY_HEADER.exec(line);

    if (!openedAt && header) {
      const after = line.slice(header.index + header[0].length - 5);
      const closed = /-----.{0,20}?["'`]/.test(after) && !after.includes('-----END');

      if (!closed) openedAt = n;
    }

    if (openedAt && n >= first) inside.add(n);

    if (openedAt && (line.includes('-----END') || n - openedAt >= MAX_KEY_BLOCK)) openedAt = 0;
  }

  return inside;
}

/** Per file version (its lines array, see source-files): the nesting read so far. */
interface FileCache {
  /** Names this version in the redacted-line cache. */
  id: number;
  /**
   * The nesting at the start of line i + 1 (the last entry: where the reading stopped),
   * read from the file's first line as far as errors have needed; null from a line on that
   * couldn't be read (too long, nested too deep).
   */
  starts: Array<TemplateStack | null>;
  /** Lines that couldn't be read with certainty (see LiteralScan.ambiguous). */
  ambiguous: Set<number>;
  /** The file may hold JSX (see readFurther). */
  jsx: boolean;
}

const caches = new WeakMap<string[], FileCache>();
let nextId = 0;

function cacheOf(lines: string[], jsx: boolean): FileCache {
  let cache = caches.get(lines);

  if (!cache)
    caches.set(lines, (cache = { id: nextId++, starts: [[]], ambiguous: new Set(), jsx }));

  return cache;
}

/** Redacted lines, by file version and line, least recently used first, bounded by size. */
const redactedLines = new Map<string, RedactedLine>();
let redactedChars = 0;

/** @internal Characters held by the redacted-line cache (tests). */
export function redactedCacheChars(): number {
  return redactedChars;
}

/**
 * Reads the nesting further, from where the file's reading stopped, until a balanced
 * boundary (nothing open) after `last`, the file's end, or SCAN_BUDGET_CHARS on this call.
 *
 * In a file that may hold JSX (any but `.ts`, `.mts`, `.cts`, `.mjs`, `.cjs`), the reading
 * stops at the first line with a `<` that may open a tag: JSX text (`<p>don't</p>`, `See https://x.dev`, a sentence on a line of its own
 * between tags) has no quotes around it, so nothing short of a JSX parser tells it from
 * code. That line and every one after it are in doubt; the lines above it can't be inside
 * JSX, which only a `<` opens, and are read as in any file.
 */
function readFurther(lines: string[], last: number, cache: FileCache): void {
  const starts = cache.starts;
  let budget = SCAN_BUDGET_CHARS;

  while (starts.length <= lines.length && budget > 0) {
    if (starts.length > last + 1 && starts.at(-1)?.length === 0) return;

    const before = starts.at(-1)!;
    const n = starts.length;
    const line = lines[n - 1]!;

    budget -= Math.min(line.length, MAX_SCANNED_LINE) + 1;

    if (
      before === null ||
      line.length > MAX_SCANNED_LINE ||
      (cache.jsx && MAY_OPEN_TAG.test(line))
    ) {
      starts.push(null);
      continue;
    }

    const scanned = scanLiterals(line, before);

    if (scanned.ambiguous) cache.ambiguous.add(n);

    starts.push(scanned.stack);
  }
}

/**
 * The nesting each line from `first` to `last` starts in, or null where it's in doubt. A
 * line is read with certainty only between two balanced boundaries (nothing open) the
 * reading has reached, and only when nothing on it was ambiguous. Anything else (a template
 * still open where the reading stopped, a line too long to read, a `/` that may divide or
 * start a regex) is shown as `[redacted]`: fail closed.
 */
function nestingStates(
  lines: string[],
  first: number,
  last: number,
  cache: FileCache,
): Array<TemplateStack | null> {
  readFurther(lines, last, cache);

  const starts = cache.starts;
  const states: Array<TemplateStack | null> = [];
  /** The line ending at the first balanced boundary at or after the current line's end. */
  let balancedEnd = 0;

  for (let n = first; n <= last; n++) {
    const start = n <= starts.length ? starts[n - 1]! : null;

    if (balancedEnd < n) {
      balancedEnd = Infinity;

      for (let k = n + 1; k <= starts.length; k++) {
        const boundary = starts[k - 1];

        if (boundary === null || boundary === undefined) break;

        if (boundary.length === 0) {
          balancedEnd = k - 1;
          break;
        }
      }
    }

    const known = start !== null && balancedEnd !== Infinity && !cache.ambiguous.has(n);

    states.push(known ? start : null);
  }

  return states;
}

/** Line n with its literals redacted: once per line, kept while the cache has room. */
function redactedLine(
  lines: string[],
  n: number,
  start: TemplateStack,
  cache: FileCache,
): RedactedLine {
  const key = `${cache.id}:${n}`;
  const cached = redactedLines.get(key);

  if (cached) {
    redactedLines.delete(key);
    redactedLines.set(key, cached);

    return cached;
  }

  const line = redactLiterals(lines[n - 1]!.trimEnd(), start);

  redactedLines.set(key, line);
  redactedChars += line.text.length;

  while (redactedChars > REDACTED_CACHE_CHARS) {
    const [oldest, value] = redactedLines.entries().next().value!;

    redactedLines.delete(oldest);
    redactedChars -= value.text.length;
  }

  return line;
}

/**
 * A line whose nesting is in doubt: its strings can't be told from its code, so nothing of
 * it is shown but its indentation.
 */
function masked(line: string): string {
  const indent = /^[ \t]{0,200}/.exec(line)![0];

  return line.trim() ? `${indent}[redacted]` : '';
}

/**
 * A redacted line, cut to MAX_SOURCE_LINE characters: a window around the frame's column
 * (mapped through the literals' redaction) so minified code shows the failing expression.
 * The credential patterns read the window and a margin either side.
 */
function cutLine(line: RedactedLine, column: number): string {
  const text = line.text;

  if (text.length <= MAX_SOURCE_LINE) return redactCode(text);

  const at = Math.min(Math.max(line.column(column) - 1, 0), text.length);
  const from = Math.max(0, at - MAX_SOURCE_LINE / 2 - CUT_MARGIN);
  const to = Math.min(text.length, at + MAX_SOURCE_LINE / 2 + CUT_MARGIN);
  const wide = redactCode(`${text.slice(from, at)}${SENTINEL}${text.slice(at, to)}`);
  const mark = Math.max(0, wide.indexOf(SENTINEL));
  const clean = wide.replace(SENTINEL, '');
  const start = Math.max(0, Math.min(mark - MAX_SOURCE_LINE / 2, clean.length - MAX_SOURCE_LINE));
  const head = from + start > 0 ? '…' : '';
  const tail = start + MAX_SOURCE_LINE < clean.length || to < text.length ? '…' : '';

  return `${head}${clean.slice(start, start + MAX_SOURCE_LINE)}${tail}`;
}

/**
 * The numbered lines `first` to `last` of `frame.file`: every string and template literal's
 * text replaced with `[redacted]` (a line in doubt shown as `[redacted]` whole: in a file
 * that may hold JSX, every line from the first tag on), private key blocks
 * hidden, credentials in the code stripped, the frame's line marked and cut around its
 * column.
 */
export function renderLines(
  lines: string[],
  first: number,
  last: number,
  frame: { file: string; line: number; column: number },
): string[] {
  const width = String(last).length;
  const keyLines = privateKeyLines(lines, first, last);
  const cache = cacheOf(lines, !NO_JSX_FILE.test(frame.file));
  const states = nestingStates(lines, first, last, cache);
  const out: string[] = [];

  for (let n = first; n <= last; n++) {
    const marker = n === frame.line ? '>' : ' ';
    const state = states[n - first]!;
    let source: string;

    if (keyLines.has(n)) source = '[redacted private key]';
    else if (state === null) source = masked(lines[n - 1]!);
    else
      source = cutLine(redactedLine(lines, n, state, cache), n === frame.line ? frame.column : 1);

    out.push(`${marker} ${String(n).padStart(width)} | ${source}`);
  }

  return out;
}
