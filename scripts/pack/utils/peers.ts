import { SCOPE } from '../pack.constants';
import type { WorkspacePackage } from './workspace';

export interface MergedPeers {
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional: true }>;
}

interface Version {
  major: number;
  minor: number;
  patch: number;
  pre?: string;
}

/** A range one package declares for a peer. */
interface Declared {
  range: string;
  from: string;
}

/** The versions a range names (`^18.0.0 || >=19.1` → 18.0.0, 19.1.0), padded to x.y.z. */
function versionsIn(range: string): Version[] {
  const named = /(?<![\w.-])(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/g;

  return [...range.matchAll(named)].map((m) => ({
    major: Number(m[1]),
    minor: Number(m[2] ?? 0),
    patch: Number(m[3] ?? 0),
    pre: m[4],
  }));
}

/**
 * Versions to compare ranges on: each version they name, its prerelease and one just above it
 * (`rc.1` → `rc.1.0`), and its neighbours just above and below at every level (the next patch,
 * minor and major; the patch, minor and major before it), plus the extremes. A range's bounds
 * sit on the versions it names, so a version one range takes and another refuses turns up
 * among them.
 */
function probes(ranges: string[]): string[] {
  const out = new Set(['0.0.0', '0.0.1', '0.1.0', '999999.0.0']);

  for (const { major: M, minor: m, patch: p, pre } of ranges.flatMap(versionsIn)) {
    if (pre) out.add(`${M}.${m}.${p}-${pre}`).add(`${M}.${m}.${p}-${pre}.0`);

    out
      .add(`${M}.${m}.${p}`)
      .add(`${M}.${m}.${p + 1}`)
      .add(`${M}.${m + 1}.0`)
      .add(`${M + 1}.0.0`);

    if (p > 0) out.add(`${M}.${m}.${p - 1}`);

    if (m > 0) out.add(`${M}.${m - 1}.999`);

    if (M > 0) out.add(`${M - 1}.999.999`);
  }

  return [...out];
}

const satisfies = (version: string, range: string) => Bun.semver.satisfies(version, range);

/**
 * One range for a peer several packages declare: the one every other range contains, checked
 * on the {@link probes} of all of them. Ranges no probe satisfies together are incompatible;
 * when none is contained in all the others they have to be aligned by hand. Equivalent ranges
 * are picked by their text, so the result doesn't depend on the packages' order.
 */
function mergeRanges(peer: string, declared: Declared[]): string {
  const ranges = [...new Set(declared.map((d) => d.range))].sort();

  if (ranges.length === 1) return ranges[0]!;

  const versions = probes(ranges);
  const label = `${peer}: ${declared.map((d) => `${d.from} wants ${d.range}`).join(', ')}`;

  if (!versions.some((v) => ranges.every((r) => satisfies(v, r))))
    throw new Error(`incompatible peer ranges for ${label}`);

  const narrowest = ranges.find((r) =>
    versions.filter((v) => satisfies(v, r)).every((v) => ranges.every((o) => satisfies(v, o))),
  );

  if (narrowest === undefined)
    throw new Error(`no peer range is contained in all the others, align them: ${label}`);

  return narrowest;
}

/**
 * The union of every package's third-party peers, all optional (a peer one package requires
 * stays required). `@bunavel/*` peers are dropped: they ship inside `bunavel`.
 */
export function mergePeers(packages: WorkspacePackage[]): MergedPeers {
  const declared = new Map<string, Declared[]>();
  const required = new Set<string>();

  for (const pkg of packages) {
    const peers = pkg.manifest.peerDependencies ?? {};
    const meta = pkg.manifest.peerDependenciesMeta ?? {};

    for (const peer of Object.keys(meta)) {
      if (!(peer in peers))
        throw new Error(`${pkg.name}: peerDependenciesMeta lists ${peer}, which isn't a peer`);
    }

    for (const [peer, range] of Object.entries(peers)) {
      if (peer.startsWith(SCOPE)) continue;

      if (!meta[peer]?.optional) required.add(peer);

      declared.set(peer, [...(declared.get(peer) ?? []), { range, from: pkg.name }]);
    }
  }

  const peerDependencies: Record<string, string> = {};
  const peerDependenciesMeta: Record<string, { optional: true }> = {};

  for (const peer of [...declared.keys()].sort()) {
    peerDependencies[peer] = mergeRanges(peer, declared.get(peer)!);

    if (!required.has(peer)) peerDependenciesMeta[peer] = { optional: true };
  }

  return { peerDependencies, peerDependenciesMeta };
}
