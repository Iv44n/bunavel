import { createInterface, type Interface } from 'node:readline';
import type { ReplSessionOptions } from './interfaces/repl-session-options.interface';
import { INCOMPLETE } from './repl-evaluator';
import { CONTINUATION_PROMPT, EXIT_HINT, HELP_TEXT, REPL_COMMANDS } from './repl.constants';
import { completeInput } from './utils/complete-input';
import { declaresLast } from './utils/declares-last';
import { trimStack } from './utils/trim-stack';

const INTERRUPTED = Symbol('interrupted');

/**
 * One read-eval-print loop on node:readline. Not node:repl: probed in Bun 1.5, it rejects
 * TypeScript, prints `Promise { <pending> }` instead of awaiting a result, and runs piped
 * lines with top-level await out of order.
 *
 * Lines are handled one at a time, in order, even when they arrive together (piped input) or
 * while an evaluation is still awaiting: each waits for the one before it. run() resolves once
 * the session is over; the caller then closes the app.
 *
 * - `.exit`, close() (a signal, Ctrl+C twice) and Ctrl+D in a terminal end it at once: lines
 *   not run yet are dropped, and a pending evaluation is no longer waited for (the call itself
 *   keeps running until the app closes).
 * - The end of piped input lets the lines already read run, and waits for the last of them to
 *   settle; a signal stops that wait.
 * - Ctrl+C clears the line or an unfinished multi-line input; on an empty prompt it shows how
 *   to leave, and a second one in a row ends the session. While an evaluation is awaiting, it
 *   stops waiting for it and the session goes on.
 */
export class ReplSession {
  private readonly rl: Interface;
  private readonly queue: string[] = [];
  private readonly done = Promise.withResolvers<void>();
  /** Lines of an input that isn't complete yet. */
  private buffer: string[] = [];
  private draining = false;
  /** Input is over: finish once the queue is drained. */
  private ended = false;
  /** Ending now: the queue is dropped and nothing more runs. */
  private closing = false;
  private finished = false;
  /**
   * Holds the process open until the session finishes: once piped input ends, a pending
   * evaluation may have nothing else keeping the event loop alive, and Bun would exit (code 13,
   * an unsettled top-level await) before the app closes.
   */
  private keepAlive: ReturnType<typeof setInterval> | undefined;
  /** Ctrl+C presses in a row on an empty prompt. */
  private interrupts = 0;
  /** Stops waiting for the evaluation in progress. */
  private interruptEvaluation: (() => void) | undefined;

  constructor(private readonly options: ReplSessionOptions) {
    const { input, output, terminal, history } = options;

    this.rl = createInterface({
      input,
      output,
      terminal,
      prompt: options.prompt,
      completer: completeInput,
      history: history ? [...history.entries] : [],
      historySize: history?.size ?? 0,
      removeHistoryDuplicates: true,
    });
    this.rl.on('line', (line) => {
      this.interrupts = 0;
      this.queue.push(line);
      void this.drain();
    });
    this.rl.on('close', () => {
      this.ended = true;

      // Ctrl+D in a terminal leaves now; the end of piped input lets what was read run.
      if (terminal) this.stop();

      void this.drain();
    });
    this.rl.on('SIGINT', () => this.interrupt());

    // Emitted only in terminal mode, with the whole list (newest first). Probed in Bun 1.5:
    // node:readline's docs cover the event, Bun's compatibility notes don't.
    if (history) this.rl.on('history', (entries: string[]) => history.save(entries));
  }

  /** Shows the first prompt; resolves when the session ends. */
  run(): Promise<void> {
    this.keepAlive = setInterval(() => {}, 2 ** 30);
    this.prompt();

    return this.done.promise;
  }

  /** Ends the session now: lines not run yet are dropped, a pending evaluation isn't awaited. */
  close(): void {
    this.stop();
    this.rl.close();
    void this.drain();
  }

  write(text: string): void {
    this.options.output.write(`${text}\n`);
  }

  private prompt(): void {
    this.rl.setPrompt(this.buffer.length > 0 ? CONTINUATION_PROMPT : this.options.prompt);
    this.rl.prompt();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;

    this.draining = true;

    try {
      while (this.queue.length > 0 && !this.closing) await this.handle(this.queue.shift()!);
    } finally {
      this.draining = false;
    }

    if (this.ended || this.closing) this.finish();
    else this.prompt();
  }

  /** Drops what hasn't run and stops waiting for the evaluation in progress. */
  private stop(): void {
    this.closing = true;
    this.queue.length = 0;
    this.buffer = [];
    this.interruptEvaluation?.();
  }

  private finish(): void {
    if (this.finished) return;

    this.finished = true;
    this.queue.length = 0;
    clearInterval(this.keepAlive);
    this.done.resolve();
  }

  private async handle(line: string): Promise<void> {
    const trimmed = line.trim();

    if (/^\.[a-z]+$/i.test(trimmed)) return this.command(trimmed);

    this.buffer.push(line);
    const source = this.buffer.join('\n');
    let code: string | typeof INCOMPLETE;

    try {
      code = this.options.evaluator.compile(source);
    } catch (error) {
      this.buffer = [];

      // The transpiler's message is all there is: its stack is the REPL's own.
      return this.write(`Uncaught SyntaxError: ${(error as Error).message}`);
    }

    if (code === INCOMPLETE) return;

    this.buffer = [];

    if (code.trim() !== '') await this.evaluate(code, declaresLast(code));
  }

  private command(name: string): void {
    switch (name) {
      case '.exit':
        this.stop();
        this.rl.close();

        return;
      case '.break':
        this.buffer = [];

        return;
      case '.help':
        this.write(HELP_TEXT);

        return;
      default:
        this.write(`Unknown command ${name}. Commands: ${REPL_COMMANDS.join(', ')}`);
    }
  }

  /** Runs the code and prints its value; `quiet` (a declaration) prints only errors. */
  private async evaluate(code: string, quiet: boolean): Promise<void> {
    const evaluation = this.options.evaluator.evaluate(code).then((value) => ({ value }));

    // Rejections are reported below; this one only keeps an interrupted run's from being unhandled.
    evaluation.catch(() => {});

    const interrupted = new Promise<typeof INTERRUPTED>((resolve) => {
      this.interruptEvaluation = () => resolve(INTERRUPTED);
    });

    try {
      const result = await Promise.race([evaluation, interrupted]);

      if (result === INTERRUPTED)
        this.write('Interrupted (the call is still running in the background)');
      else if (!quiet && result.value !== undefined) this.write(this.inspect(result.value));
    } catch (error) {
      this.printError(error);
    } finally {
      this.interruptEvaluation = undefined;
    }
  }

  private interrupt(): void {
    if (this.interruptEvaluation) return this.interruptEvaluation();

    if (this.rl.line.length > 0 || this.buffer.length > 0) {
      this.interrupts = 0;
      this.buffer = [];
      // Ctrl+E then Ctrl+U: to the end of the line, then delete everything before the cursor.
      this.rl.write(null, { ctrl: true, name: 'e' });
      this.rl.write(null, { ctrl: true, name: 'u' });
      this.write('');
      this.prompt();

      return;
    }

    if (++this.interrupts >= 2) return this.close();

    this.write(`\n${EXIT_HINT}`);
    this.prompt();
  }

  /** An Error by its stack, trimmed, rather than inspected: Bun's code frame would show the transpiled input. */
  private printError(error: unknown): void {
    this.write(`Uncaught ${error instanceof Error ? trimStack(error) : this.inspect(error)}`);
  }

  private inspect(value: unknown): string {
    return Bun.inspect(value, { colors: this.options.colors });
  }
}
