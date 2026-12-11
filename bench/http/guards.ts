/**
 * Guards that keep a run from publishing a wrong number: a leftover listener measured under
 * another server's name, or a filtered, empty or failed run replacing the full results file.
 */

/**
 * Throws when something already answers `url` before a server is spawned. A server left on the
 * bench port by a killed run would answer every check and be measured under each name in turn.
 */
export async function assertPortFree(url: string) {
  const answered = await fetch(url, { signal: AbortSignal.timeout(1000) }).then(
    () => true,
    () => false,
  );

  if (answered)
    throw new Error(
      `something already answers ${url} (a server left over from a killed run?): stop it first`,
    );
}

/** Throws when the spawned server has exited: whatever answered was not it. */
export function assertAlive(proc: { exitCode: number | null }, name: string) {
  if (proc.exitCode !== null)
    throw new Error(`${name} exited (${proc.exitCode}) while being measured`);
}

/**
 * Where a run writes its results: `<target>.partial.json` instead of `target` when the lineup
 * was filtered, nothing was measured, or something failed, so the full file is never replaced
 * with fewer rows.
 */
export function resultsFile(
  target: string,
  run: { filtered: boolean; rows: number; failed: number },
) {
  const partial = run.filtered || run.rows === 0 || run.failed > 0;

  return partial ? target.replace(/(\.json)?$/, '.partial.json') : target;
}

/** Exits 1 when a filter matched no server, rather than writing an empty results file. */
export function requireLineup(lineup: unknown[], filter: string[] | undefined) {
  if (lineup.length > 0) return;

  console.error(`no server matches ${filter?.join(',') ?? '(no filter)'}`);
  process.exit(1);
}
