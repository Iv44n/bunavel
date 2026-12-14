# 36-queues

An email API that sends in the background with `bunavel/queue` (BullMQ on Redis). `defineQueue()`
declares the `emails` queue's jobs and a zod schema for each, so `add()` is typed by job name and
the worker validates `job.data` before `EmailsConsumer` runs. Failed jobs are retried three times
with a fixed backoff, a permanent error (`UnrecoverableError`) fails a job at once, and
`StatsService` takes a snapshot once a minute with `@Scheduled`, once per tick across every
instance of the app.

Docs: [Queues](/docs/application/queues) (`docs/content/docs/application/queues.mdx`).

## Run

```sh
bun src/main.ts                                  # Redis at redis://localhost:6379
REDIS_URL=redis://localhost:6380 bun src/main.ts  # another Redis
```

`PORT` defaults to 3000. Keys are prefixed with `sample-36`. The SMTP server is a stand-in
(`MailerService`): addresses containing `flaky` are refused on the first two tries, and addresses at
`bounce.test` are refused for good.

## Try it

```sh
curl -X POST localhost:3000/emails/welcome -H 'content-type: application/json' \
  -d '{"to":"ada@example.com","name":"Ada"}'
# {"jobId":"1"}

curl -X POST localhost:3000/emails/welcome -H 'content-type: application/json' \
  -d '{"to":"flaky@example.com","name":"Flo"}'
# {"jobId":"2"}

curl -X POST localhost:3000/emails/welcome -H 'content-type: application/json' \
  -d '{"to":"nobody@bounce.test","name":"Nobody"}'
# {"jobId":"3"}

# The order id is the job id, so a repeated request doesn't send a second receipt.
curl -X POST localhost:3000/emails/receipt -H 'content-type: application/json' \
  -d '{"to":"ada@example.com","orderId":"A-1001","amount":42}'
# {"jobId":"receipt-A-1001"}

curl localhost:3000/emails/jobs/2   # right away: the first try failed, a retry is waiting
# {"id":"2","name":"welcome","state":"delayed","attemptsMade":1,"result":null,"failedReason":"421 try again later"}

curl localhost:3000/emails/jobs/2   # two seconds later: delivered on the third try
# {"id":"2","name":"welcome","state":"completed","attemptsMade":3,"result":{"messageId":"msg-3"},"failedReason":"421 try again later"}

curl localhost:3000/emails/jobs/3   # an UnrecoverableError: no retries
# {"id":"3","name":"welcome","state":"failed","attemptsMade":1,"result":null,"failedReason":"550 no such user: nobody@bounce.test"}

curl localhost:3000/emails/sent
# [{"messageId":"msg-1","to":"ada@example.com","subject":"Welcome, Ada!","attempt":1},
#  {"messageId":"msg-2","to":"ada@example.com","subject":"Receipt for A-1001: 42.00 USD","attempt":1},
#  {"messageId":"msg-3","to":"flaky@example.com","subject":"Welcome, Flo!","attempt":3}]

curl localhost:3000/stats           # first start against this Redis: the scheduler's first tick ran
# [{"at":"2026-12-14T13:51:26.912Z","sent":0}]

curl 'localhost:3000/admin/queues?queue=emails&failed=1'
# {"queues":[{"name":"emails","prefix":"sample-36","paused":false,"counts":{"waiting":0,"active":0,
#  "delayed":0,"prioritized":0,"waiting-children":0,"completed":3,"failed":1},"failed":[{"id":"3",
#  "name":"welcome","failedReason":"550 no such user: nobody@bounce.test","attemptsMade":1,...}]}]}
```

A receipt's `currency` defaults to `USD` in the schema: the producer may leave it out, and the
handler always gets it. `failedReason` keeps the last error even when a later try succeeded.

The receipt deduplication (job id `receipt-<orderId>`) only lasts while that job is kept in Redis:
`removeOnComplete` (an hour) and `removeOnFail` (a day) in `AppModule` bound it, and a request
after the job is removed queues a new receipt. For a lasting guarantee, record sent receipts in
your database.

`@Scheduled` creates a BullMQ job scheduler in Redis. An `every` schedule runs its first tick when
that scheduler is first registered; a restart finds it already there and keeps its timing, so
there is no extra snapshot at boot.
`/admin/queues` is `QueueStatus` mounted in `src/main.ts`; mounts skip guards, so protect it in a
real app.

## Test

```sh
bun test                                        # unit tests only
TEST_REDIS_URL=redis://localhost:6379 bun test  # the e2e suite against Redis too
```

The unit tests call `EmailsConsumer`'s handlers directly, without Redis. The e2e suite boots the
whole app against `TEST_REDIS_URL` with the key prefix `sample_36_queues` (deleted before and
after), retries 50 ms apart, and checks retries, the unrecoverable failure, deduplication, the
worker's validation of bad job data, the scheduled tick and `QueueStatus`. Without
`TEST_REDIS_URL` it is skipped.
