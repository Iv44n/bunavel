/** Throws unless `tags` is an array of non-empty strings; returns them without duplicates. */
export function checkTags(tags: readonly string[], where: string): string[] {
  if (!Array.isArray(tags)) throw new TypeError(`${where}: tags must be an array of strings`);

  for (const tag of tags) {
    if (typeof tag !== 'string' || tag === '')
      throw new TypeError(`${where}: a tag must be a non-empty string, got ${String(tag)}`);
  }

  return [...new Set(tags)];
}
