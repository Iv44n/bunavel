/**
 * A file-system error for a path that does not exist: missing, running through a file (`a/b`
 * when `a` is one), or with a segment longer than a file name may be (no such file can
 * exist, so a read finds nothing; a write reports it).
 */
export function isMissingPath(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;

  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ENAMETOOLONG';
}
