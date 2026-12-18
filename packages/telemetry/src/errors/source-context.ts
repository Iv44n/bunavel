import { isAbsolute, relative, resolve } from 'node:path';
import { MAX_SOURCE_CONTEXT } from './errors.constants';
import { isAppFrame, parseStack, type StackFrame } from './stack-frames';
import { readSourceLines, sourceMapOf } from './source-files';
import { renderLines } from './source-lines';

/** Where an app frame points, through its source map when the file has one. */
export interface ResolvedFrame {
  functionName: string | undefined;
  file: string;
  line: number;
  column: number;
}

export interface SourceContext {
  /** The lines around each readable app frame (`> 12 | throw ...`); undefined if none was. */
  text: string | undefined;
  /** The top app frame, for the `code.*` attributes, whether or not its source was read. */
  top: ResolvedFrame;
}

/** Whether `path` is under `root` (by path: a file that's gone still counts). */
function insideRoot(path: string, root: string): boolean {
  const rel = relative(root, path);

  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** A frame's file as an absolute path: `file://` URLs converted, relative ones under `root`. */
function absoluteFile(file: string, root: string): string {
  if (file.startsWith('file://')) return Bun.fileURLToPath(file);

  return isAbsolute(file) ? file : resolve(root, file);
}

/**
 * The source lines around the top `frames` app frames of a stack (after its `header`, see
 * parseStack), `lines` either side, secrets redacted. App frames are those under `root`,
 * not in `node_modules`, a bundle's frames once resolved through its map. Undefined when
 * the stack has no app frame. Never throws: a frame that can't be read is skipped.
 */
export function sourceContextOf(
  stack: string,
  header: string,
  options: { lines: number; frames: number; root: string },
): SourceContext | undefined {
  let top: ResolvedFrame | undefined;
  const blocks: string[] = [];
  // Frames looked at, at most: each may stat a file and its map.
  let tries = options.frames * 4;

  for (const frame of parseStack(stack, header)) {
    if (blocks.length >= options.frames || tries <= 0) break;

    if (!isAppFrame(frame)) continue;

    try {
      // A malformed file:// URL throws here: that frame is skipped.
      if (!insideRoot(absoluteFile(frame.file, options.root), options.root)) continue;

      tries--;
      const found = resolveFrame(frame, options.root);

      if (!found) continue;

      top ??= found.frame;
      const block = describe(found.frame, found.lines, options.lines, options.root);

      if (block) blocks.push(block);
    } catch {
      // A file that vanished or a map that lies: no context for this frame.
    }
  }

  if (!top) return undefined;

  const text = blocks.length === 0 ? undefined : blocks.join('\n\n');

  return {
    text: text && text.length > MAX_SOURCE_CONTEXT ? text.slice(0, MAX_SOURCE_CONTEXT) : text,
    top,
  };
}

/**
 * Where an app frame points, through its file's source map when it has one, with the
 * source lines the map carries. Undefined when it isn't the app's code after all.
 */
function resolveFrame(
  frame: StackFrame,
  root: string,
): { frame: ResolvedFrame; lines: string[] | undefined } | undefined {
  const file = absoluteFile(frame.file, root);

  if (!insideRoot(file, root)) return undefined;

  const original = sourceMapOf(file, root)?.lookup(frame.line, frame.column);
  const resolved: ResolvedFrame = original
    ? {
        functionName: frame.functionName,
        file: original.source,
        line: original.line,
        column: original.column,
      }
    : { functionName: frame.functionName, file, line: frame.line, column: frame.column };

  // A bundle's frame can map into a bundled dependency: not the app's code either.
  if (resolved.file.includes('/node_modules/') || resolved.file.includes('\\node_modules\\'))
    return undefined;

  return { frame: resolved, lines: original?.lines };
}

/** The `at` line and the numbered source lines around a frame; undefined if unreadable. */
function describe(
  frame: ResolvedFrame,
  mapLines: string[] | undefined,
  around: number,
  root: string,
): string | undefined {
  const lines = mapLines ?? readSourceLines(frame.file, root);

  if (!lines || frame.line < 1 || frame.line > lines.length) return undefined;

  const first = Math.max(1, frame.line - around);
  const last = Math.min(lines.length, frame.line + around);
  const name = frame.functionName ? `${frame.functionName} ` : '';
  const out = [`at ${name}(${frame.file}:${frame.line}:${frame.column})`];

  out.push(...renderLines(lines, first, last, frame));

  return out.join('\n');
}
