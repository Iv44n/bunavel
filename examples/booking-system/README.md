# Booking system

A booking API on Postgres: staff set up resources with opening hours in an IANA time zone,
customers see each day's free slots and book them, and bookings can be cancelled until they start.
A row lock on the resource serializes bookings, and an exclusion constraint
(`btree_gist`) makes overlapping confirmed bookings impossible. Instants are stored in UTC; the API
accepts only times with an offset and answers both UTC and the resource's local time.

The tutorial: [Booking system](/docs/tutorials/booking-system)
(`docs/content/docs/tutorials/booking-system.mdx`).

## Run

```sh
cp .env.example .env   # set DATABASE_URL and a real STAFF_PASSWORD
bun src/main.ts
```

The database role must be allowed to `create extension btree_gist` (the schema does it at boot).
`BOOKING_HORIZON_DAYS` (default 180) limits how far ahead slots are shown and booked, and
`BOOKING_LIMIT` (default 5) how many upcoming bookings one customer may hold.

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

Databases are named `example_booking_<file>_<pid>` and dropped afterwards. The concurrency test
holds the resource lock itself, so it fails if the lock is removed; another inserts an overlapping
row directly to check the exclusion constraint. Without `TEST_PG_URL` only `time.test.ts` and
`config.test.ts` run.

## Docker

`Dockerfile` builds the bundle into an `oven/bun` image with `bun install --frozen-lockfile`, so
it needs a `bun.lock`. This folder has none (it runs from the bunavel workspace); in your own copy,
run `bun install` once to create it.
