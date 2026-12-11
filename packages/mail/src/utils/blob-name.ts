/** The base name of a `Bun.file()` (or File) attachment. */
export function blobName(content: unknown): string | undefined {
  const name = content instanceof Blob ? (content as Blob & { name?: unknown }).name : undefined;

  return typeof name === 'string' && name !== '' ? (name.split(/[\\/]/).pop() ?? name) : undefined;
}
