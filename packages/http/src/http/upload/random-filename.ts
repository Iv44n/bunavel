/** The lowercased extension with its dot (`'.png'`), or `''`. A leading dot (`.env`) isn't one. */
export function extensionOf(name: string | undefined): string {
  if (!name) return '';

  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');

  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

/**
 * A fresh, time-ordered name for storing an upload: `Bun.randomUUIDv7()` plus the file's
 * extension (when it's plain alphanumerics). The client's file name never reaches the path.
 *
 *   await Bun.write(`./uploads/${randomFilename(file)}`, file);
 */
export function randomFilename(file: { name?: string }): string {
  const ext = extensionOf(file.name);

  return Bun.randomUUIDv7() + (/^\.[a-z0-9]{1,16}$/.test(ext) ? ext : '');
}
