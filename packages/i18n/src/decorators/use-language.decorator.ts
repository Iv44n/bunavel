import { runInLanguage } from '../language-context';

type Method = (this: unknown, ...args: never[]) => unknown;

/**
 * Runs the method in the language `pick` returns from its arguments: for work that runs
 * outside a request, such as a queue job carrying the language its request had.
 *
 *   // where the job is added: { ...data, lang: i18n.language }
 *   @Process('welcome')
 *   @UseLanguage((job: Job<{ lang: string }>) => job.data.lang)
 *   async welcome(job: Job<{ lang: string }>) { ... this.i18n.t('mail.welcome') ... }
 *
 * When `pick` returns undefined the method runs in the language it would have had.
 */
export function UseLanguage<A extends unknown[]>(pick: (...args: A) => string | undefined | null) {
  return function <M extends (this: never, ...args: A) => unknown>(
    method: M,
    context: ClassMethodDecoratorContext,
  ): M {
    if (context.kind !== 'method') throw new TypeError('@UseLanguage() decorates methods');

    const wrapped = function (this: unknown, ...args: A): unknown {
      const lang = pick(...args);
      const call = () => (method as unknown as Method).apply(this, args as unknown as never[]);

      return lang ? runInLanguage(lang, call) : call();
    };

    return wrapped as unknown as M;
  };
}
