import { isAbsolute, relative, sep } from 'node:path';

/** Where a build message points, as Bun reports it (`line` and `column` count from 1). */
export interface BuildLogPosition {
  file: string;
  line: number;
  column: number;
  lineText?: string;
  length?: number;
}

/** The part of a `BuildMessage` or `ResolveMessage` printed here. */
export interface BuildLogLike {
  message: string;
  position?: BuildLogPosition | null;
}

/**
 * A build message with its location: the message, then `at <file>:<line>:<column>` (the file
 * relative to `root` when it's inside it) and the source line with a caret under the column.
 * `String(message)` would print only `BuildMessage: <message>`.
 */
export function formatBuildLog(log: BuildLogLike, root: string): string {
  const at = log.position;

  if (!at?.file) return log.message;

  const rel = relative(root, at.file);
  const file = rel && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? rel : at.file;
  const lines = [log.message, `  at ${file}:${at.line}:${at.column}`];

  if (at.lineText) {
    const gutter = String(at.line);
    const { text, column } = around(at.lineText, Math.max(0, at.column - 1));
    // Tabs stay tabs, so the caret lines up however the terminal renders them.
    const pad = text.slice(0, column).replace(/[^\t]/g, ' ');
    // Never past the end of the line (a span can run onto the next ones).
    const carets = Math.max(1, Math.min(at.length ?? 1, text.length - column));

    lines.push(`  ${gutter} | ${text}`);
    lines.push(`  ${' '.repeat(gutter.length)} | ${pad}${'^'.repeat(carets)}`);
  }

  return lines.join('\n');
}

/** Longest source line printed whole; a longer one (minified code) is cut around the column. */
const MAX_LINE = 120;
const CONTEXT = 40;

/** `line` cut to MAX_LINE around `column` (0-based), with `…` where it was cut. */
function around(line: string, column: number): { text: string; column: number } {
  if (line.length <= MAX_LINE) return { text: line, column: Math.min(column, line.length) };

  const start = Math.max(0, Math.min(column - CONTEXT, line.length - MAX_LINE));
  const end = Math.min(line.length, start + MAX_LINE);
  const head = start > 0 ? '…' : '';
  const tail = end < line.length ? '…' : '';

  return { text: head + line.slice(start, end) + tail, column: column - start + head.length };
}
