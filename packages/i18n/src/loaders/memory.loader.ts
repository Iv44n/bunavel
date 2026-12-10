import type { I18nLoader, Translations } from '../interfaces/loader.interface';

/** Catalogs held in memory: what `translations` uses. */
export class MemoryLoader implements I18nLoader {
  constructor(private readonly translations: Readonly<Translations>) {}

  load(): Translations {
    return { ...this.translations };
  }
}
