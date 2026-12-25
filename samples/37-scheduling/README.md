# 37-scheduling

In-process scheduled jobs with `bunavel/schedule`. `SessionsCleanupService` purges expired sessions
with `@Cron` (every five minutes, UTC, and once at boot), `StatsService` warms a stats cache with
`@Timeout` and refreshes it with `@Interval`, and `RemindersService` adds timeouts at runtime
through `SchedulerRegistry`. The `/jobs` routes list every job and run, stop or start one by name.

Docs: [Task scheduling](/docs/application/task-scheduling)
(`docs/content/docs/application/task-scheduling.mdx`).

## Run

```sh
bun src/main.ts
```

`PORT` defaults to 3000. Jobs run in this process: with several instances, each runs its own. For
a job that must run once per tick across instances, see `@Scheduled` in
[Queues](/docs/application/queues) (sample 36-queues).

## Try it

```sh
curl localhost:3000/jobs   # right after boot: the cron job already ran once (runOnInit)
# [{"name":"sessions.purge","kind":"cron","schedule":"*/5 * * * *","active":true,"nextRun":"2026-12-14T13:55:00.000Z","runs":1,"lastRun":"2026-12-14T13:53:50.318Z"},
#  {"name":"stats.warm","kind":"timeout","schedule":500,"active":true,"nextRun":"2026-12-14T13:53:50.818Z","runs":0,"lastRun":null},
#  {"name":"stats.refresh","kind":"interval","schedule":10000,"active":true,"nextRun":"2026-12-14T13:54:00.318Z","runs":0,"lastRun":null}]

curl -X POST localhost:3000/sessions -H 'content-type: application/json' -d '{"user":"ada","ttlSeconds":0}'
# {"id":"47a2d1de-88b1-4e42-bfa5-507502ee6c73","user":"ada","expiresAt":"2026-12-14T13:53:50.601Z"}

curl -X POST localhost:3000/sessions -H 'content-type: application/json' -d '{"user":"bob","ttlSeconds":3600}'
# {"id":"53733afb-e98a-401e-b153-18fa456fcc2b","user":"bob","expiresAt":"2026-12-14T14:53:50.610Z"}

curl localhost:3000/stats  # filled by the @Timeout half a second after boot
# {"activeSessions":2,"users":2,"refreshedAt":"2026-12-14T13:53:50.820Z","refreshes":1}

curl -X POST localhost:3000/jobs/sessions.purge/run   # run the cron job now
# {"name":"sessions.purge","kind":"cron","schedule":"*/5 * * * *","active":true,"nextRun":"2026-12-14T13:55:00.000Z","runs":2,"lastRun":"2026-12-14T13:53:51.145Z"}

curl localhost:3000/sessions
# [{"id":"53733afb-e98a-401e-b153-18fa456fcc2b","user":"bob","expiresAt":"2026-12-14T14:53:50.610Z"}]

curl -X POST localhost:3000/jobs/stats.refresh/stop   # pause the interval
# {"name":"stats.refresh","kind":"interval","schedule":10000,"active":false,"nextRun":null,"runs":0,"lastRun":null}

curl -X POST localhost:3000/jobs/stats.refresh/run    # a stopped job can still be run by hand
# {"name":"stats.refresh","kind":"interval","schedule":10000,"active":false,"nextRun":null,"runs":1,"lastRun":"2026-12-14T13:53:51.170Z"}

curl -X POST localhost:3000/reminders -H 'content-type: application/json' -d '{"message":"feed the cat","delayMs":2000}'
# {"id":1,"message":"feed the cat","dueAt":"2026-12-14T13:53:53.188Z","firedAt":null}

curl localhost:3000/reminders   # two seconds later
# [{"id":1,"message":"feed the cat","dueAt":"2026-12-14T13:53:53.188Z","firedAt":"2026-12-14T13:53:53.190Z"}]

curl -X POST localhost:3000/jobs/nope/run
# {"statusCode":404,"message":"No scheduled job named \"nope\""}
```

While a reminder is pending, `GET /jobs` lists it as `reminder-1` (kind `timeout`); once it has
fired, it leaves the registry. Run early with `POST /jobs/reminder-1/run`, it would stay armed and
fire again, so `RemindersService` deletes it once it has run. On shutdown (`enableShutdownHooks()`), every job
stops and running ones get up to `shutdownTimeout` (5 s here) to finish.

## Test

```sh
bun test
```

No service needed, and nothing waits long: the e2e suite checks the registered jobs, the cron
job's boot run and next fire time, runs jobs on demand, waits 600 ms for the half-second
`@Timeout`, stops and restarts the interval, and fires a 30 ms reminder. The unit test calls the
cron method directly, without `ScheduleModule`.
