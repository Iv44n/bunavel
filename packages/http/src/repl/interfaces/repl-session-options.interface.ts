import type { ReplEvaluator } from '../repl-evaluator';
import type { ReplHistory } from '../repl-history';

/** @internal What a ReplSession runs on: `repl()` fills it from ReplOptions. */
export interface ReplSessionOptions {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
  readonly terminal: boolean;
  readonly colors: boolean;
  readonly prompt: string;
  readonly evaluator: ReplEvaluator;
  readonly history?: ReplHistory;
}
