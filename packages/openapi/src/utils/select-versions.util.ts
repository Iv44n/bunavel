import type { RouteDefinition } from '@bunavel/http';
import { warn } from './warn.util';

/**
 * The routes one document lists. With `version`, routes of other versions are left out
 * (unversioned and VERSION_NEUTRAL ones stay). URI versions have paths of their own; header,
 * media-type and custom versions share one, which a document can list once per method: a
 * route of `version` wins over a neutral one there, else the first is kept and the others
 * are reported.
 */
export function selectVersions(
  routes: readonly RouteDefinition[],
  version: string | undefined,
): RouteDefinition[] {
  const kept = routes.filter(
    (r) => version === undefined || r.version === undefined || r.version === version,
  );
  const key = (r: RouteDefinition) => `${r.method} ${r.path}`;
  const versionedKeys = new Set(
    kept.filter((r) => r.kind === 'controller' && r.version !== undefined).map(key),
  );
  const seen = new Set<string>();

  return kept.filter((r) => {
    if (r.kind !== 'controller') return true;

    const k = key(r);

    // A neutral route sharing its path with the requested version's route steps aside.
    if (version !== undefined && r.version === undefined && versionedKeys.has(k)) return false;

    if (!seen.has(k)) {
      seen.add(k);

      return true;
    }

    warn(
      `${k}${r.version === undefined ? '' : ` (version '${r.version}')`} shares its path with ` +
        'another version and is left out; pass `version` to document one version',
    );

    return false;
  });
}
