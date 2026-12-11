import type { Formatters } from './format/formatters';
import type { Message, Part } from './format/message.types';
import { MessageSyntaxError, parseMessage } from './format/parse-message';
import type { Translations } from './interfaces/loader.interface';
import { flatten } from './utils/flatten';
import { canonicalTag, LanguageMatcher } from './utils/language-matcher';

type Warn = (message: string) => void;

/**
 * Every language's messages, compiled once (at boot and on each reload), and each language's
 * fallback chain. Languages are canonical tags (`en_US` is loaded as `en-US`). Immutable: a
 * reload builds a new one and swaps it in.
 */
export class Catalog {
  readonly matcher: LanguageMatcher;
  readonly fallback: string;
  private readonly chains = new Map<string, readonly string[]>();

  private constructor(
    readonly messages: ReadonlyMap<string, ReadonlyMap<string, Message>>,
    fallback: string,
    fallbacks: Readonly<Record<string, string | readonly string[]>>,
    warn: Warn,
  ) {
    this.matcher = new LanguageMatcher([...messages.keys()]);

    if (canonicalTag(fallback) === undefined)
      throw new Error(`I18nModule: fallbackLanguage "${fallback}" is not a valid language tag`);

    const fallbackLang = this.matcher.match(fallback)?.lang ?? canonicalTag(fallback)!;

    this.fallback = fallbackLang;
    // Fallback steps, keyed by the catalog language their key matches.
    const steps = new Map<string, string[]>();

    for (const [from, to] of Object.entries(fallbacks)) {
      const lang = this.matcher.match(from)?.lang;

      if (lang === undefined) {
        warn(`i18n: fallbacks["${from}"] names no loaded language; ignored`);
        continue;
      }

      for (const target of typeof to === 'string' ? [to] : to) {
        const step = this.matcher.match(target)?.lang;

        if (step === undefined)
          warn(`i18n: fallbacks["${from}"] step "${target}" names no loaded language`);
        else (steps.get(lang) ?? steps.set(lang, []).get(lang)!).push(step);
      }
    }

    for (const lang of messages.keys()) {
      const chain = [lang];

      const add = (candidate: string) => {
        if (!chain.includes(candidate)) chain.push(candidate);
      };

      for (const parent of this.matcher.parentsOf(lang)) add(parent);

      for (const step of steps.get(lang) ?? []) add(step);

      add(fallbackLang);
      this.chains.set(lang, chain);
    }

    if (!this.chains.has(fallbackLang)) this.chains.set(fallbackLang, [fallbackLang]);
  }

  /**
   * Compiles `translations`. A language that isn't a valid tag, two spellings of one language,
   * a message that doesn't parse or a style no formatter knows throws, naming it.
   */
  static build(
    translations: Translations,
    fallback: string,
    fallbacks: Readonly<Record<string, string | readonly string[]>>,
    formatters: Formatters,
    warn: Warn,
  ): Catalog {
    const messages = new Map<string, Map<string, Message>>();

    for (const [name, tree] of Object.entries(translations)) {
      const lang = canonicalTag(name);

      if (lang === undefined) throw new Error(`i18n: "${name}" is not a valid language tag`);

      if (messages.has(lang))
        throw new Error(`i18n: "${name}" and another catalog are both the language "${lang}"`);

      const compiled = new Map<string, Message>();
      let flat: Map<string, string>;

      try {
        flat = flatten(tree, (key) =>
          warn(
            `i18n: "${key}" is defined twice in "${lang}" (a dotted key and a nested one); the last wins`,
          ),
        );
      } catch (error) {
        throw new Error(`i18n: catalog "${lang}": ${(error as Error).message}`, { cause: error });
      }

      for (const [key, source] of flat) {
        try {
          const message = parseMessage(source);

          if (typeof message !== 'string') checkStyles(message, formatters);

          compiled.set(key, message);
        } catch (error) {
          const why =
            error instanceof MessageSyntaxError ? error.message : (error as Error).message;

          throw new Error(`i18n: bad message "${key}" in "${lang}": ${why}`, { cause: error });
        }
      }

      messages.set(lang, compiled);
    }

    return new Catalog(messages, fallback, fallbacks, warn);
  }

  get languages(): readonly string[] {
    return this.matcher.languages;
  }

  /** The languages `lang` (a supported one) falls back through, itself first. */
  chain(lang: string): readonly string[] {
    return this.chains.get(lang) ?? [lang, this.fallback];
  }

  /** Every key of every language, sorted. */
  keys(): string[] {
    const all = new Set<string>();

    for (const messages of this.messages.values()) for (const key of messages.keys()) all.add(key);

    return [...all].sort();
  }
}

function checkStyles(parts: readonly Part[], formatters: Formatters): void {
  for (const part of parts) {
    if (typeof part === 'string') continue;

    if (part.k === 1 && part.style !== undefined) formatters.check('number', part.style);
    else if (part.k === 2 && part.style !== undefined)
      formatters.check(part.time ? 'time' : 'date', part.style);
    else if (part.k === 3 || part.k === 4) {
      for (const branch of Object.values(part.options))
        if (typeof branch !== 'string') checkStyles(branch, formatters);

      if (part.k === 3 && part.exact)
        for (const branch of part.exact.values())
          if (typeof branch !== 'string') checkStyles(branch, formatters);
    }
  }
}
