import type { SQL } from 'bun';
import { claimAtOnce } from './claim-at-once';
import { claimFilter, dueRows, eachPriority } from './claim-due';
import { decodeClaimed, journalIds, type ClaimedInstance } from './claim-decode';
import { decodeInstance, num } from './rows';
import type { SqlWorkflowStore } from './sql-workflow-store';

/** @internal A registered workflow, as claims see it. */
export interface ClaimDefinition {
  name: string;
  versions: number[];
  concurrency?: { limit: number };
  rateLimit?: { max: number; durationMs: number };
}

/** @internal */
export interface ClaimRequest {
  now: number;
  leaseMs: number;
  max: number;
  workflows: ClaimDefinition[];
  /** Instances this process is still running: never claimed again by it. */
  exclude?: string[];
  /** How long an instance held back by a full concurrency group waits before it is looked at again. */
  blockedDelayMs?: number;
  /** Read each claimed instance's journal too (the worker does; `claim()` doesn't). */
  journals?: boolean;
}

export type { ClaimedInstance } from './claim-decode';

interface Candidate {
  id: string;
  name: string;
  concurrency_key: string | null;
  rate_limit_key: string | null;
}

/**
 * @internal Lease up to `max` due instances of the registered workflows (and versions), lowest
 * priority value first, unset first of all. One READ COMMITTED transaction: `FOR UPDATE SKIP
 * LOCKED` picks rows no other worker is claiming (SQLite: the IMMEDIATE transaction is the only
 * writer). Limited workflows serialize on a lock row per (workflow, key), taken in sorted order
 * before counting, so two workers can't both see a free slot: a concurrency limit counts live
 * leases, a rate limit counts executions in a fixed window (adjacent windows can together admit
 * up to twice `max`). An instance over its rate limit waits for the next window; one held back
 * by a full concurrency group waits `blockedDelayMs` (until an execution of its group ends,
 * which makes the group runnable again), so a blocked backlog never fills the claim window.
 * Each claimed instance gets a lease token of its own: its execution's. Their journals are read
 * in the same transaction, after the leases are taken: a fenced write of an earlier holder that
 * was under way held the instance row, so the lease update waited for it and the read sees it.
 * Each instance is decoded on its own (`decodeClaimed`): a row that can't be read fails only its
 * instance.
 */
export async function claimInstances(
  store: SqlWorkflowStore,
  req: ClaimRequest,
): Promise<ClaimedInstance[]> {
  if (req.max <= 0 || req.workflows.length === 0) return [];

  if (store.dialect.name !== 'sqlite' && !req.workflows.some((w) => w.concurrency || w.rateLimit))
    return claimAtOnce(store, req);

  const defs = new Map(req.workflows.map((w) => [w.name, w]));
  const n = store.names;

  return store.transaction(async (tx) => {
    let where = claimFilter(tx, req);

    // Concurrency groups already at their limit are left out, so their backlog can't fill
    // the window and hide other due work (the lock rows below still decide; this only filters).
    for (const g of await fullGroups(tx, store, req)) {
      where = tx`${where} and not (name = ${g.name} and coalesce(concurrency_key, '') = ${g.key})`;
    }

    const limited = req.workflows.some((w) => w.concurrency || w.rateLimit);
    const cap = limited ? req.max * 4 + 8 : req.max;
    const pick = (priorities: number[] | undefined, room: number) =>
      tx`select id, name, concurrency_key, rate_limit_key
        ${dueRows(tx, store, req.now, where, priorities)}
        limit ${room} ${tx.unsafe(store.dialect.skipLocked)}` as Promise<Candidate[]>;
    let candidates: Candidate[] = [];

    if (store.dialect.name !== 'mysql') candidates = await pick(undefined, cap);
    else
      await eachPriority(
        (fn) => fn(tx),
        store,
        req.now,
        () => where,
        cap,
        async (_, priorities, room) => {
          const got = await pick(priorities, room);

          candidates.push(...got);

          return got.length;
        },
      );

    if (candidates.length === 0) return [];

    const lockKeys = new Set<string>();

    for (const c of candidates) {
      const def = defs.get(c.name)!;

      if (def.concurrency) lockKeys.add(`cc:${c.name}:${c.concurrency_key ?? ''}`);

      if (def.rateLimit) lockKeys.add(`rl:${c.name}:${c.rate_limit_key ?? ''}`);
    }

    for (const key of [...lockKeys].sort()) await store.dialect.lockRow(tx, n.locks, key);

    const picked: string[] = [];
    const tokens: string[] = [];
    const full = new Set<string>();
    const blocked: string[] = [];
    // Leases are written after the loop: count this claim's picks against each group's limit.
    const pickedIn = new Map<string, number>();

    for (const c of candidates) {
      const def = defs.get(c.name)!;
      const group = `${c.name}\u0000${c.concurrency_key ?? ''}`;

      if (def.concurrency) {
        const room = def.concurrency.limit - (pickedIn.get(group) ?? 0);

        if (full.has(group) || room <= 0 || !(await hasSlot(tx, store, c, room, req.now))) {
          full.add(group);
          blocked.push(c.id);
          continue;
        }
      }

      if (picked.length >= req.max) continue;

      if (def.rateLimit && !(await takeRate(tx, store, c, def.rateLimit, req.now))) continue;

      picked.push(c.id);
      tokens.push(Bun.randomUUIDv7());
      pickedIn.set(group, (pickedIn.get(group) ?? 0) + 1);
    }

    if (blocked.length > 0)
      // A woken suspended instance is due to run: 'running' (unleased) says so, and lets
      // freeGroup() find it when a slot frees.
      await tx`update ${tx(n.instances)} set available_at = ${req.now + (req.blockedDelayMs ?? req.leaseMs)},
          status = case when status = 'suspended' then 'running' else status end
        where id in ${tx(blocked)}`;

    if (picked.length === 0) return [];

    // One statement leases them all, each under a token of its own.
    let token = tx`case id`;

    picked.forEach((id, i) => (token = tx`${token} when ${id} then ${tokens[i]}`));
    const lease = tx`update ${tx(n.instances)}
        set locked_by = ${token} end, locked_until = ${req.now + req.leaseMs},
            status = case when status in ('pending', 'suspended') then 'running' else status end,
            executions = executions + 1, started_at = coalesce(started_at, ${req.now}),
            updated_at = ${req.now}
      where id in ${tx(picked)}`;

    // MySQL has no RETURNING: it reads the leased rows back.
    if (store.dialect.name === 'mysql') await lease;

    const rows =
      store.dialect.name === 'mysql'
        ? await tx`select * from ${tx(n.instances)} where id in ${tx(picked)} and locked_by in ${tx(tokens)}`
        : await tx`${lease} returning *`;
    const ids = req.journals ? journalIds([...rows]) : [];
    const journal =
      ids.length > 0
        ? ((await tx`select * from ${tx(n.journal)} where instance_id in ${tx(ids)}
          order by started_at, seq`) as Array<Record<string, unknown>>)
        : undefined;

    return decodeClaimed(
      [...rows].map((row: Record<string, unknown>) => ({
        id: String(row.id),
        token: String(row.locked_by),
        decode: () => decodeInstance(row),
      })),
      journal,
    );
  });
}

async function hasSlot(
  tx: SQL,
  store: SqlWorkflowStore,
  c: Candidate,
  limit: number,
  now: number,
): Promise<boolean> {
  const [row] = await tx`select count(*) as n from ${tx(store.names.instances)}
     where name = ${c.name} and coalesce(concurrency_key, '') = ${c.concurrency_key ?? ''}
       and locked_until is not null and locked_until > ${now}`;

  return num(row?.n ?? 0) < limit;
}

async function takeRate(
  tx: SQL,
  store: SqlWorkflowStore,
  c: Candidate,
  rate: { max: number; durationMs: number },
  now: number,
): Promise<boolean> {
  const n = store.names;
  const key = c.rate_limit_key ?? '';
  const window = Math.floor(now / rate.durationMs) * rate.durationMs;
  const [row] = await tx`select count from ${tx(n.rateLimits)}
     where workflow = ${c.name} and rl_key = ${key} and window_start = ${window}`;

  if (num(row?.count ?? 0) >= rate.max) {
    await tx`update ${tx(n.instances)} set available_at = ${window + rate.durationMs} where id = ${c.id}`;

    return false;
  }

  if (row)
    await tx`update ${tx(n.rateLimits)} set count = count + 1
       where workflow = ${c.name} and rl_key = ${key} and window_start = ${window}`;
  else
    await tx`insert into ${tx(n.rateLimits)} (workflow, rl_key, window_start, count)
             values (${c.name}, ${key}, ${window}, 1)`;

  return true;
}

/** Groups of limited workflows whose live leases reach their limit (at most 100 listed). */
async function fullGroups(
  tx: SQL,
  store: SqlWorkflowStore,
  req: ClaimRequest,
): Promise<Array<{ name: string; key: string }>> {
  const limits = new Map(
    req.workflows.filter((w) => w.concurrency).map((w) => [w.name, w.concurrency!.limit]),
  );

  if (limits.size === 0) return [];

  const rows = (await tx`select name, coalesce(concurrency_key, '') as k, count(*) as n
      from ${tx(store.names.instances)}
     where name in ${tx([...limits.keys()])} and locked_until is not null and locked_until > ${req.now}
     group by name, coalesce(concurrency_key, '')`) as Array<{
    name: string;
    k: string;
    n: unknown;
  }>;

  return rows
    .filter((r) => num(r.n) >= limits.get(r.name)!)
    .slice(0, 100)
    .map((r) => ({ name: r.name, key: r.k }));
}
