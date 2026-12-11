import { join, resolve, sep } from 'node:path';
import type { I18nLoader, Translations } from '../interfaces/loader.interface';
import { CatalogWatcher } from './catalog-watcher';
import { assertAcyclic, deepMerge, isPlainObject, UNSAFE_KEYS } from '../utils/flatten';

export interface FileLoaderOptions {
  /** The locales directory: `locales/en.json`, `locales/en/common.json`, `locales/fr/admin/users.yaml`. */
  path: string;
  /** Reload when a file changes (for development). Default false. */
  watch?: boolean;
  /** How long changes settle before a reload, in ms. Default 50. */
  debounceMs?: number;
  /**
   * After the watch breaks (or the directory is deleted), the first wait before watching
   * again, in ms; it doubles while it keeps failing, up to 30 s. Default 1000.
   */
  watchRetryMs?: number;
}

const FILES = new Bun.Glob('**/*.{json,yaml,yml}');
const EXTENSION = /\.(json|ya?ml)$/;

/**
 * JSON and YAML catalogs from a directory, read with Bun.Glob and Bun.file, YAML parsed by
 * Bun.YAML. `<lang>.json` holds a language's root keys; `<lang>/<ns>.json` puts its keys under
 * `ns` (`<lang>/admin/users.json` under `admin.users`), merged over the root file's.
 */
export class FileLoader implements I18nLoader {
  readonly root: string;

  constructor(private readonly options: FileLoaderOptions) {
    this.root = resolve(options.path);
  }

  async load(): Promise<Translations> {
    const files: string[] = [];

    for await (const file of FILES.scan({ cwd: this.root, onlyFiles: true }))
      files.push(file.split(sep).join('/'));

    // Root files first, then namespaces from shallow to deep: deeper files win.
    files.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
    const out: Translations = Object.create(null);

    for (const file of files) {
      const segments = file.replace(EXTENSION, '').split('/');

      // A file or directory named __proto__ (or constructor, prototype) is not a namespace.
      if (segments.some((s) => UNSAFE_KEYS.has(s))) continue;

      const [lang, ...ns] = segments;
      const data = await readCatalog(join(this.root, file), file);
      let target = (out[lang!] ??= Object.create(null)) as Record<string, unknown>;

      for (const segment of ns) {
        const next = Object.hasOwn(target, segment) ? target[segment] : undefined;

        target = isPlainObject(next) ? next : (target[segment] = Object.create(null));
      }

      deepMerge(target, data);
    }

    return out;
  }

  watch(onChange: () => void, onError?: (error: Error) => void): () => void {
    if (!this.options.watch) return () => {};

    const watcher = new CatalogWatcher({
      root: this.root,
      // A catalog changed, or a directory (no extension) was renamed or added.
      relevant: (file) => file === '' || EXTENSION.test(file) || !/\.[^/\\]+$/.test(file),
      debounceMs: this.options.debounceMs ?? 50,
      retryMs: this.options.watchRetryMs ?? 1000,
      onChange,
      onError,
    });

    return () => watcher.close();
  }
}

async function readCatalog(path: string, name: string): Promise<Record<string, unknown>> {
  const text = await Bun.file(path).text();
  let data: unknown;

  try {
    data = name.endsWith('.json') ? JSON.parse(text) : Bun.YAML.parse(text);
    assertAcyclic(data);
  } catch (error) {
    throw new Error(`i18n: cannot parse ${name}: ${(error as Error).message}`, { cause: error });
  }

  // An empty YAML file is an empty catalog.
  if (data === null || data === undefined) return {};

  if (!isPlainObject(data)) throw new Error(`i18n: ${name} must hold an object of messages`);

  return data;
}
