/** One `at` line of a V8-format stack (the format Bun writes `error.stack` in). */
export interface StackFrame {
  functionName: string | undefined;
  file: string;
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
}

/** Stack lines scanned at most (a deep recursion can have thousands). */
const MAX_LINES = 200;

/**
 * The frames of a stack, top first, after its header. When the stack starts with `header`
 * (the error's `Name: message` as read now), all of it is skipped, however many lines the
 * message has, so `at` lines inside a message (`\n    at x (/etc/passwd:1:1)`) can't pass
 * for frames. When it doesn't (the message changed after the stack was made, or a getter
 * gives another), only the first line is: what a frame may name is still limited when it's
 * read (see source-files). Lines that aren't `at` lines are skipped. Parsed with index
 * scans, not a regex, so a hostile stack can't make it slow.
 */
export function parseStack(stack: string, header: string): StackFrame[] {
  const frames: StackFrame[] = [];
  const headerEnd = header && stack.startsWith(header) ? header.length : 0;
  const lineEnd = stack.indexOf('\n', headerEnd);
  let start = lineEnd < 0 ? stack.length : lineEnd + 1;

  for (let n = 0; n < MAX_LINES && start < stack.length; n++) {
    let end = stack.indexOf('\n', start);

    if (end < 0) end = stack.length;

    const frame = parseLine(stack.slice(start, end).trim());

    if (frame) frames.push(frame);

    start = end + 1;
  }

  return frames;
}

/** `at fn (file:line:col)`, `at file:line:col`, `at async fn (file:line:col)`. */
function parseLine(text: string): StackFrame | undefined {
  if (!text.startsWith('at ')) return undefined;

  let rest = text.slice(3);

  if (rest.startsWith('async ')) rest = rest.slice(6);

  let functionName: string | undefined;
  let location = rest;

  if (rest.endsWith(')')) {
    const open = rest.indexOf(' (');

    if (open < 0) return undefined;

    functionName = rest.slice(0, open);
    location = rest.slice(open + 2, -1);
  }

  const lastColon = location.lastIndexOf(':');
  const prevColon = location.lastIndexOf(':', lastColon - 1);

  if (prevColon <= 0) return undefined;

  const line = Number(location.slice(prevColon + 1, lastColon));
  const column = Number(location.slice(lastColon + 1));

  if (!Number.isInteger(line) || !Number.isInteger(column) || line < 1) return undefined;

  const file = location.slice(0, prevColon);

  return { functionName: functionName || undefined, file, line, column: Math.max(column, 1) };
}

/** A relative code file, as a `bun build --compile` binary names its frames (`src/t.ts`). */
const RELATIVE_CODE = /^[\w@-][\w@./-]{0,500}\.[cm]?[jt]sx?$/;

/**
 * Whether a frame may point at the app's own code: a file path (absolute, `file://`, or
 * relative as in a compiled binary), outside `node_modules`, not one of Bun's or Node's
 * modules. Whether it's under the app's directory is decided when it's read.
 */
export function isAppFrame(frame: StackFrame): boolean {
  const file = frame.file;

  if (file.includes('/node_modules/') || file.includes('\\node_modules\\')) return false;

  if (file.startsWith('file://')) return true;

  // Absolute: `/app/src/x.ts`, `C:\app\x.ts`. Not `bun:`, `node:`, `native`, `[native code]`.
  return file.startsWith('/') || /^[A-Za-z]:[\\/]/.test(file) || RELATIVE_CODE.test(file);
}
