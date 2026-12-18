import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where a generated position came from. Line and column are 1-based. */
export interface OriginalPosition {
  /** An absolute path when the map's sources are paths, else the source as written. */
  source: string;
  line: number;
  column: number;
  /** The source's lines from the map's `sourcesContent`, when it has it. */
  lines: string[] | undefined;
}

interface RawSourceMap {
  version: number;
  sources: unknown[];
  sourcesContent?: unknown[];
  sourceRoot?: unknown;
  mappings: string;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const DIGITS = new Int8Array(128).fill(-1);

for (let i = 0; i < BASE64.length; i++) DIGITS[BASE64.charCodeAt(i)] = i;

/**
 * A version 3 source map, decoded the first time a position is looked up. Index maps
 * (`sections`) aren't read: Bun's bundler doesn't write them.
 */
export class SourceMap {
  /**
   * Per generated line: [generated column, source, original line, original column] runs; a
   * source of -1 marks a run with none.
   */
  private lines: Int32Array[] | undefined;
  /** `sourcesContent` split into lines, by source index, as first needed. */
  private readonly contentLines = new Map<number, string[]>();

  private constructor(
    private readonly raw: RawSourceMap,
    private readonly dir: string,
  ) {}

  /** The map in `json`, its relative sources resolved against `dir`; undefined if invalid. */
  static parse(json: string, dir: string): SourceMap | undefined {
    let raw: unknown;

    try {
      raw = JSON.parse(json);
    } catch {
      return undefined;
    }

    if (!isRawMap(raw)) return undefined;

    return new SourceMap(raw, dir);
  }

  /** The original position of a generated one (1-based line and column). */
  lookup(line: number, column: number): OriginalPosition | undefined {
    const segments = this.decoded()[line - 1];

    if (!segments || segments.length === 0) return undefined;

    // The last run starting at or before the column.
    const col = column - 1;
    let lo = 0;
    let hi = segments.length / 4 - 1;
    let found = -1;

    while (lo <= hi) {
      const mid = (lo + hi) >> 1;

      if (segments[mid * 4]! <= col) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }

    // Before the first run, or in a run mapped to no source: nothing to show.
    if (found < 0) return undefined;

    const index = segments[found * 4 + 1]!;

    if (index < 0) return undefined;

    const source = this.raw.sources[index];

    if (typeof source !== 'string') return undefined;

    return {
      source: this.resolveSource(source),
      line: segments[found * 4 + 2]! + 1,
      column: segments[found * 4 + 3]! + 1,
      lines: this.sourceLines(index),
    };
  }

  private sourceLines(index: number): string[] | undefined {
    const cached = this.contentLines.get(index);

    if (cached) return cached;

    const content = this.raw.sourcesContent?.[index];

    if (typeof content !== 'string') return undefined;

    const lines = content.split(/\r?\n/);

    this.contentLines.set(index, lines);

    return lines;
  }

  private resolveSource(source: string): string {
    const root = typeof this.raw.sourceRoot === 'string' ? this.raw.sourceRoot : '';
    const joined = root && !root.endsWith('/') ? `${root}/${source}` : root + source;

    if (joined.startsWith('file://')) {
      try {
        return fileURLToPath(joined);
      } catch {
        return joined;
      }
    }

    // A URL-like source (`webpack://`, `bun://`) stays as written.
    if (/^[a-z][a-z0-9+.-]{0,30}:\/\//i.test(joined)) return joined;

    return isAbsolute(joined) ? joined : resolve(this.dir, joined);
  }

  private decoded(): Int32Array[] {
    return (this.lines ??= decodeMappings(this.raw.mappings));
  }
}

function isRawMap(value: unknown): value is RawSourceMap {
  if (typeof value !== 'object' || value === null) return false;

  const v = value as Partial<RawSourceMap>;

  return v.version === 3 && Array.isArray(v.sources) && typeof v.mappings === 'string';
}

/** The `mappings` field: VLQ runs, `,` between runs, `;` between generated lines. */
function decodeMappings(mappings: string): Int32Array[] {
  const lines: Int32Array[] = [];
  let current: number[] = [];
  let source = 0;
  let origLine = 0;
  let origCol = 0;
  let genCol = 0;
  const fields: number[] = [];
  let i = 0;

  const flush = (): void => {
    if (fields.length >= 4) {
      genCol += fields[0]!;
      source += fields[1]!;
      origLine += fields[2]!;
      origCol += fields[3]!;
      current.push(genCol, source, origLine, origCol);
    } else if (fields.length >= 1) {
      // A run of generated code with no source: kept, so the run before doesn't claim it.
      genCol += fields[0]!;
      current.push(genCol, -1, 0, 0);
    }

    fields.length = 0;
  };

  while (i <= mappings.length) {
    const c = i < mappings.length ? mappings.charCodeAt(i) : 59; // a final `;`

    if (c === 44 /* , */) {
      flush();
      i++;
    } else if (c === 59 /* ; */) {
      flush();
      lines.push(Int32Array.from(sortRuns(current)));
      current = [];
      genCol = 0;
      i++;
    } else {
      // One VLQ value: 5 bits per digit, continuation in bit 6, sign in the lowest bit.
      let value = 0;
      let shift = 0;
      let digit: number;

      do {
        const code = mappings.charCodeAt(i++);

        digit = code < 128 ? DIGITS[code]! : -1;

        if (digit < 0) return lines; // malformed: keep what decoded

        value += (digit & 31) * 2 ** shift;
        shift += 5;
      } while (digit & 32 && shift < 50);

      fields.push(value % 2 === 1 ? -Math.floor(value / 2) : Math.floor(value / 2));
    }
  }

  return lines;
}

/** Runs are written in column order by every bundler; sorted anyway if one isn't. */
function sortRuns(runs: number[]): number[] {
  for (let k = 4; k < runs.length; k += 4) {
    if (runs[k]! >= runs[k - 4]!) continue;

    const grouped: number[][] = [];

    for (let j = 0; j < runs.length; j += 4) grouped.push(runs.slice(j, j + 4));

    grouped.sort((a, b) => a[0]! - b[0]!);

    return grouped.flat();
  }

  return runs;
}
