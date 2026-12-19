// Drives repl() in-process for test/repl*.test.ts: input and output are in-memory streams.
import { PassThrough } from 'node:stream';
import type { ModuleImport } from 'bunavel';
import { repl, type ReplOptions } from 'bunavel/repl';

export interface Driven {
  input: PassThrough;
  /** Everything written so far. */
  text(): string;
  /** Resolves once the text contains `needle` (fails after 3 s). */
  waitFor(needle: string | RegExp): Promise<void>;
  /** repl()'s promise. */
  done: Promise<void>;
}

/** Starts a session without a terminal or history unless `options` says otherwise. */
export function drive(root: ModuleImport, options: ReplOptions = {}): Driven {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';

  output.on('data', (chunk: Buffer) => {
    text += chunk.toString();
  });

  const done = repl(root, { input, output, historyFile: false, terminal: false, ...options });

  return {
    input,
    text: () => text,
    async waitFor(needle) {
      const deadline = Date.now() + 3000;
      const found = () => (typeof needle === 'string' ? text.includes(needle) : needle.test(text));

      while (!found()) {
        if (Date.now() > deadline) throw new Error(`no ${String(needle)} in output:\n${text}`);

        await Bun.sleep(5);
      }
    },
    done,
  };
}

/** Pipes `lines` in, ends the input and resolves with all the output once repl() is done. */
export async function session(
  root: ModuleImport,
  lines: string[],
  options: ReplOptions = {},
): Promise<string> {
  const d = drive(root, options);

  d.input.end(`${lines.join('\n')}\n`);
  await d.done;

  return d.text();
}
