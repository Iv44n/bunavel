# Booking system

A booking API on Postgres and Drizzle: staff set up resources with opening hours in an IANA time
zone, customers see each day's free slots and book them, and bookings can be cancelled until they
start. A row lock on the resource serializes bookings, and an exclusion constraint
(`btree_gist`) makes overlapping confirmed bookings impossible. Instants are stored in UTC; the API
accepts only times with an offset and answers both UTC and the resource's local time.

The tutorial: [Booking system](/docs/tutorials/booking-system)
(`docs/content/docs/tutorials/booking-system.mdx`). Drizzle: [/docs/data/drizzle](/docs/data/drizzle).

## Run

```sh
cp .env.example .env   # set DATABASE_URL and a real STAFF_PASSWORD
bun run migrate        # applies drizzle/ (run it again after pulling new migrations)
bun src/main.ts
```

The schema is `src/database/schema.ts`. After changing it, `bun run db:generate` writes the next
migration into `drizzle/`. The exclusion constraint is in a hand-written migration,
`drizzle/20261214171132_booking_no_overlap/migration.sql`, and the role running the migrations must
be allowed to `create extension btree_gist`. `BOOKING_HORIZON_DAYS` (default 180) limits how far
ahead slots are shown and booked, and `BOOKING_LIMIT` (default 5) how many upcoming bookings one
customer may hold.

## Try it

```sh
curl -X POST localhost:3000/resources -H "authorization: Bearer $STAFF" -H 'content-type: application/json' \
  -d '{"name":"Tennis court 1","timeZone":"Europe/Berlin","opensAt":"09:00","closesAt":"12:00","slotMinutes":60}'
# {"id":1,"name":"Tennis court 1","timeZone":"Europe/Berlin","opensAt":"09:00","closesAt":"12:00","slotMinutes":60,"active":true}

curl 'localhost:3000/resources/1/slots?date=2027-03-28'   # the day Berlin moves to summer time
# {"resourceId":1,"date":"2027-03-28","timeZone":"Europe/Berlin","slots":[{"startsAt":"2027-03-28T07:00:00.000Z","endsAt":"2027-03-28T08:00:00.000Z","localStartsAt":"2027-03-28T09:00:00+02:00","localEndsAt":"2027-03-28T10:00:00+02:00"},...]}

curl -X POST localhost:3000/bookings -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"resourceId":1,"startsAt":"2026-12-21T09:00:00+01:00"}'
# {"id":1,"resourceId":1,"resourceName":"Tennis court 1","timeZone":"Europe/Berlin","userId":2,"status":"confirmed","startsAt":"2026-12-21T08:00:00.000Z",...,"localStartsAt":"2026-12-21T09:00:00+01:00",...}

# The same instant in UTC, by another customer:
curl -X POST localhost:3000/bookings -H "authorization: Bearer $OTHER" -H 'content-type: application/json' \
  -d '{"resourceId":1,"startsAt":"2026-12-21T08:00:00Z"}'
# {"statusCode":409,"message":"That slot is already booked"}

curl -X POST localhost:3000/bookings/1/cancel -H "authorization: Bearer $TOKEN"
# {"id":1,...,"status":"cancelled",...}
```

## Test

```sh
TEST_PG_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun test
```

The role in `TEST_PG_URL` must be allowed to create databases (`CREATEDB`) and the `btree_gist`
extension, on Postgres 13 or later. A killed run can't drop its databases; remove leftovers with
`psql "$TEST_PG_URL" -Atc "select format('drop database %I with (force);', datname) from pg_database where datname like 'tutorial\_booking\_%'" | psql "$TEST_PG_URL"`.

It works from this folder and from the repository root (`bun test tutorials/booking-system`). Each
test app gets a migrated database of its own (`tutorial_booking_<pid>_<n>`), dropped when it
closes. Most tests run inside `inRollback()`, a transaction that rolls back, even when the test
throws, hangs or waits on a lock (with a deadline, `lock_timeout` and `statement_timeout`). The races in `bookings-concurrency.e2e.test.ts`
commit for real and clean up after each test: one holds the resource lock itself, so it fails if
the lock is removed. Without `TEST_PG_URL` only `time.test.ts` and `config.test.ts` run.

## Docker

`Dockerfile` builds the bundle and `dist/migrate.js` into an `oven/bun` image, with `drizzle/`
next to them. Run `bun dist/migrate.js` once per release, before the new version starts. The build
uses `bun install --frozen-lockfile`, so it needs a `bun.lock`. This folder has none (it runs from
the bunavel workspace); in your own copy, run `bun install` once to create it.
