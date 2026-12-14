# 49 · Distributed locks

Several instances of one app coordinating through a lock store with `bunavel/locks`. A scheduled
export fires on every instance, but `@OnOneInstance` lets only one run it and
`@WithoutOverlapping` keeps a slow run from overlapping the next, with a fencing token for the
write. A report rebuild takes a lock in code with `Locks.acquire()`, and a digest sender is active
on one instance at a time through `@LeaderElection`. Leases live in memory by default (one
process), in Postgres when `DATABASE_URL` is set, or in Redis when `REDIS_URL` is.

## Run it

Start two instances on one shared store:

```sh
REDIS_URL=redis://localhost:6379 PORT=3001 bun src/main.ts
REDIS_URL=redis://localhost:6379 PORT=3002 bun src/main.ts
# or DATABASE_URL=postgres://bunavel:bunavel@localhost:5432/bunavel for Postgres
```

Without either variable the leases are in process memory, which only excludes callers inside one
process. `INSTANCE_ID` names the instance (default `instance-<port>`).

```sh
bun test   # two instances on a shared memory store; the Postgres and Redis runs skip
TEST_PG_URL=postgres://bunavel:bunavel@localhost:5432/bunavel TEST_REDIS_URL=redis://localhost:6379 bun test
```

Each test boots two apps in one process on the same store, which behave like two instances.
`test/lease-expiry.e2e.test.ts` puts the memory store on a clock it moves, to show a dead leader's
lease expiring and a standby taking over. The
Postgres run creates a database named `sample_49_locks_<pid>` and drops it; the Redis run
prefixes its keys with `sample_49_locks:<run id>:` and deletes them.

## Try it

With the two instances above on Redis:

```sh
# One instance leads and sends the digest; the other stands by
$ curl localhost:3001/status
{"instance":"instance-3001","leader":true,"digestsSent":3}
$ curl localhost:3002/status
{"instance":"instance-3002","leader":false,"digestsSent":0}

# The first instance to run the export owns it; the other skips (202). A write refused by the
# fencing check answers 409 {"fencedOut":true,...} instead.
$ curl -X POST localhost:3001/exports
{"instance":"instance-3001","fencingToken":3,"at":"2026-12-14T14:20:22.866Z"}
$ curl -i -X POST localhost:3002/exports
HTTP/1.1 202 Accepted
{"skipped":true}

# One rebuild of a report at a time, across instances
$ curl -X POST localhost:3001/reports/sales/rebuild & sleep 0.05
$ curl -X POST localhost:3002/reports/sales/rebuild
{"statusCode":409,"message":"Report sales is already being rebuilt"}
{"name":"sales","instance":"instance-3001","fencingToken":4}
$ curl -X POST localhost:3002/reports/sales/rebuild
{"name":"sales","instance":"instance-3002","fencingToken":5}

# The scheduled tick (every 5 s) ran on the owner only
$ curl localhost:3001/exports
[{"instance":"instance-3001","fencingToken":3,"at":"2026-12-14T14:20:22.866Z"},{"instance":"instance-3001","fencingToken":6,"at":"2026-12-14T14:20:25.369Z"}]

# Stop the leader (Ctrl+C): it hands over, and the other instance takes over
$ curl localhost:3002/status
{"instance":"instance-3002","leader":true,"digestsSent":2}
```

The second instance logs:

```
instance-3002 on http://localhost:3002/ (locks: redis)
[bunavel:locks] ExportsService.export skipped: another instance owns "exports:nightly"
[bunavel:locks] ExportsService.export skipped: another instance owns "exports:nightly"
instance-3002 leads digest-leader (token 7)
```

## Where to look

- `src/exports/exports.service.ts`: `@OnOneInstance` + `@WithoutOverlapping`, with `context: true`
  for the fencing token and signal, scheduled through `SchedulerRegistry` every 5 s
  (`exportEveryMs`; the tests set 0, so no tick lands mid-test).
- `src/exports/export-log.ts`: a fenced write that refuses an older token.
- `src/reports/reports.service.ts`: `await using lock = await locks.acquire(key)`.
- `src/digest/digest.service.ts`: `@LeaderElection` and its two hooks.
- `src/app.module.ts`: `LocksModule.forRoot()` with `postgresLockStore()`, `redisLockStore()` or
  the in-memory default.

Docs: [Distributed locks](/docs/reliability/distributed-locks),
[Task scheduling](/docs/application/task-scheduling).
