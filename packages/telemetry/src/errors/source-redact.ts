import { redactText } from '@bunavel/core/internal';
import { scanLiterals, type TemplateStack } from './source-scan';

/** What replaces the text of every string and template literal in source context. */
const REDACTED = '[redacted]';

/** A source line with its literals' text replaced. */
export interface RedactedLine {
  text: string;
  /** Where a 1-based column of the original line is in `text` (a literal's: its start). */
  column(column: number): number;
}

/**
 * Replaces the text of every string and template literal on a line with `[redacted]`,
 * the quotes kept: whatever a literal holds (a key, a password, a connection string, a
 * fallback after `??`) is hidden, without guessing which literals are secret. The code
 * around them is kept. `nesting`: the nesting the line begins in, read with certainty (a
 * line in doubt is masked whole before it gets here, see source-lines).
 */
export function redactLiterals(line: string, nesting: TemplateStack): RedactedLine {
  const { literals } = scanLiterals(line, nesting);
  const parts: string[] = [];
  /** [start, end, characters removed before `end`] of each literal replaced. */
  const replaced: Array<[number, number, number]> = [];
  let last = 0;
  let removed = 0;

  for (const [start, end] of literals) {
    if (end <= start) continue;

    parts.push(line.slice(last, start), REDACTED);
    removed += end - start - REDACTED.length;
    replaced.push([start, end, removed]);
    last = end;
  }

  parts.push(line.slice(last));

  return {
    text: parts.join(''),
    column(column) {
      const at = column - 1;
      let shift = 0;

      for (const [start, end, removedBy] of replaced) {
        if (at < start) break;

        if (at < end) return start - shift + 1;

        shift = removedBy;
      }

      return at - shift + 1;
    },
  };
}

/** Webhook URLs whose path is the credential (in a comment: literals are already gone). */
const WEBHOOK_URL =
  /\bhttps?:\/\/(?:hooks\.slack\.com|(?:discord(?:app)?\.com)\/api\/webhooks|[\w-]{1,63}\.webhook\.office\.com)\/[^\s'"`]{1,1000}/gi;

/**
 * Credentials outside literals (in comments, mostly): what the logger strips from
 * messages (credential-shaped values, URL userinfo, `key=value` pairs, private keys), and
 * webhook URLs.
 */
export function redactCode(text: string): string {
  return redactText(text.replace(WEBHOOK_URL, '[redacted url]'), Infinity, Infinity, 'credentials');
}
