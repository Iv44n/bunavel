export function checkPath(path: string, what: string): string {
  // Literal paths only: one the URL parser would rewrite (spaces, non-ASCII, '..') or with
  // '%' escapes could never be requested as written.
  const parsed = URL.canParse(path, 'http://x') ? new URL(path, 'http://x').pathname : undefined;

  if (!path.startsWith('/') || path === '/' || /\/\/|[*:?#%]/.test(path) || parsed !== path) {
    throw new Error(
      `OpenApiModule.setup(): invalid ${what} '${path}': use a literal path like '/docs'`,
    );
  }

  return path.replace(/\/$/, '');
}
