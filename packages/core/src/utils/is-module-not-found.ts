const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether `error` says `specifier` itself doesn't resolve. A peer that is installed but fails to
 * resolve one of its own dependencies reports that dependency's specifier, so it doesn't match.
 */
export function isModuleNotFound(error: unknown, specifier: string): boolean {
  if (!(error instanceof Error)) return false;

  const { code, specifier: missing } = error as Error & { code?: unknown; specifier?: unknown };

  if (code !== 'MODULE_NOT_FOUND' && code !== 'ERR_MODULE_NOT_FOUND') return false;

  // Bun's ResolveMessage carries the specifier; other runtimes only say it in the message.
  if (typeof missing === 'string') return missing === specifier;

  return new RegExp(`Cannot find (module|package) '${escape(specifier)}'`).test(error.message);
}
