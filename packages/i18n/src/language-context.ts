import { AsyncLocalStorage } from 'node:async_hooks';

// A language set explicitly for a piece of work (a job, a mail, a script): wins over the
// call's resolved one, and reaches everything that work awaits.
const forced = new AsyncLocalStorage<string>();

/**
 * Runs `fn` with `lang` as the current language: `t()` without a `lang` translates to it,
 * anywhere `fn` reaches (awaits included). For work outside a request (a queue job, a
 * scheduled task, a mail sent for another user).
 *
 *   await runInLanguage(user.locale, () => this.mailer.send(welcome(user)));
 */
export function runInLanguage<R>(lang: string, fn: () => R): R {
  return forced.run(lang, fn);
}

/** @internal The language runInLanguage() set for the code running now, if any. */
export function forcedLanguage(): string | undefined {
  return forced.getStore();
}
