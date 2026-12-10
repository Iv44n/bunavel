/** One language's messages: nested objects of strings (numbers and booleans become text). */
export interface TranslationTree {
  readonly [key: string]: string | number | boolean | null | TranslationTree | readonly unknown[];
}

/** Catalogs by language. */
export type Translations = Record<string, TranslationTree>;

/** Where catalogs come from. Loaded once at boot; `watch` makes `reload()` run on changes. */
export interface I18nLoader {
  load(): Translations | Promise<Translations>;
  /** Calls `onChange` when the source changes (`onError` when watching breaks); returns a function that stops watching. */
  watch?(onChange: () => void, onError?: (error: Error) => void): () => void;
  /** The directory the catalogs live in, if any (the generated .d.ts is never written inside it). */
  readonly root?: string;
}
