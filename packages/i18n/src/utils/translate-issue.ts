import type { StandardSchemaV1 } from '@bunavel/core';
import type { ValidationMessageFormatter } from '@bunavel/http';
import type { I18nRuntime } from '../i18n-runtime';

const pathOf = (issue: StandardSchemaV1.Issue): string[] =>
  (issue.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p));

/**
 * The arguments a validation message gets: the issue's own fields (a zod issue's `minimum`,
 * `maximum`, `origin`, `expected`, `format`...), `path` (`address.city`) and `field` (`city`).
 */
function argsOf(issue: StandardSchemaV1.Issue): Record<string, unknown> {
  const path = pathOf(issue);
  const args: Record<string, unknown> = { path: path.join('.'), field: path.at(-1) ?? '' };

  for (const [key, value] of Object.entries(issue)) {
    if (key === 'message' || key === 'path' || key === 'input') continue;

    if (value === null || typeof value !== 'object') args[key] = value;
  }

  return args;
}

/**
 * Translates validation issues in the call's language: a message that is itself a key
 * (`z.string().min(3, 'errors.name_short')`) is translated; otherwise an issue with a
 * `code` tries `<prefix>.<code>_<origin|format|expected>`, then `<prefix>.<code>`.
 * Anything else keeps the schema library's message.
 */
export function issueTranslator(runtime: I18nRuntime, prefix: string): ValidationMessageFormatter {
  return (issue) => {
    const lang = runtime.current();
    const tr = (key: string) => runtime.translate(key, lang, { args: argsOf(issue) });

    if (runtime.has(issue.message, lang)) return tr(issue.message);

    const { code, origin, format, expected } = issue as unknown as Record<string, unknown>;

    if (typeof code !== 'string') return undefined;

    for (const detail of [origin, format, expected]) {
      if (typeof detail !== 'string') continue;

      const key = `${prefix}.${code}_${detail}`;

      if (runtime.has(key, lang)) return tr(key);
    }

    const key = `${prefix}.${code}`;

    return runtime.has(key, lang) ? tr(key) : undefined;
  };
}
