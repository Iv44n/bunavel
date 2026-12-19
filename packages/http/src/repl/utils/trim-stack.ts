/**
 * The first stack frame that is the REPL's own (or readline's, which handed it the line): it
 * and everything after it say where the input was run from, not where it failed.
 */
const OWN_FRAME =
  /^\s*at .*(?:\brunInThisContext\b|repl[\\/]repl-(?:session|evaluator)\.ts|node:events|internal:readline)/;

/** `error.stack` (else `name: message`) without the REPL's own frames. */
export function trimStack(error: Error): string {
  const header = `${error.name}: ${error.message}`;
  let lines = (error.stack ?? header).split('\n');
  // Code run by node:vm gets a source excerpt (`repl:2`, the line, a caret) before the header,
  // showing the transpiled input: dropped. Probed, not documented.
  const start = lines.findIndex((line) => line.startsWith(header));

  if (start > 0) lines = lines.slice(start);

  const cut = lines.findIndex((line) => OWN_FRAME.test(line));
  const kept = cut === -1 ? lines : lines.slice(0, cut);

  // Bun's stack starts with the header; keep one either way.
  return (kept[0]?.startsWith(header) ? kept : [header, ...kept]).join('\n').trimEnd();
}
