import { hasOpenTemplate } from './has-open-template';
import { transpileMessages } from './transpile-messages';

/** What Bun.Transpiler reports when input stops early (an open bracket or comment). */
const ENDS_EARLY = /end of file|to terminate multi-line comment/i;
const UNTERMINATED = /unterminated/i;

/**
 * Whether `source` failed to transpile only because more is coming, so the REPL should read
 * another line instead of reporting the error. An "unterminated" error counts only when a
 * template literal is still open: a quoted string can't go on to the next line, a template can.
 */
export function isIncompleteInput(source: string, error: unknown): boolean {
  return transpileMessages(error).some(
    (m) => ENDS_EARLY.test(m) || (UNTERMINATED.test(m) && hasOpenTemplate(source)),
  );
}
