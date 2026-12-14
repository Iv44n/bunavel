# project-management

A REST API for projects, invitations, tasks and comments on PostgreSQL with Drizzle. Sign-up and sign-in
are rate-limited, members join by accepting an invitation, and everyone in a project sees changes live
over Server-Sent Events (a stream ends when its session signs out). A `@Cron()` job reminds assignees of
tasks falling due, claiming each task in one `update ... for update skip locked` statement so several
instances never send a reminder twice. The tutorial that builds it step by step is
[Project-management API](/docs/tutorials/project-management)
(`docs/content/docs/tutorials/project-management.mdx`).

## Run

```sh
cp .env.example .env          # DATABASE_URL defaults to postgres://bunavel:bunavel@localhost:5432/project_management
bun run migrate               # applies drizzle/ (run it from this folder)
bun run start:dev             # http://localhost:3000
```

The schema is `src/database/schema.ts`; after changing it, `bun run db:generate` writes the next
migration into `drizzle/`. The app never migrates at boot: run `bun run migrate` (or the bundled
`bun dist/migrate.js`, see the tutorial) before starting a new version. In production
(`NODE_ENV=production`) `DATABASE_URL` is required.

## Try it

```sh
curl -s -X POST localhost:3000/auth/signup -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","name":"ada","password":"correct horse battery"}'
# {"token":"gBykQljzbaNU3tpo2SSl9qY4lNumxGcXeW_fLmnriY4","user":{"id":1,"name":"ada","email":"ada@example.com"}}

curl -s -X POST localhost:3000/projects -H "authorization: Bearer $ADA" \
  -H 'content-type: application/json' -d '{"name":"Launch"}'
# {"id":1,"name":"Launch","createdAt":"2026-12-14T17:32:57.847Z","role":"owner"}

curl -s -X POST localhost:3000/projects/1/invitations -H "authorization: Bearer $ADA" \
  -H 'content-type: application/json' -d '{"email":"grace@example.com"}'
# {"email":"grace@example.com"}      (202, the same answer for an address without an account)

curl -s localhost:3000/invitations -H "authorization: Bearer $GRACE"
# [{"id":1,"projectId":1,"projectName":"Launch","invitedBy":"ada"}]
curl -s -X POST localhost:3000/invitations/1/accept -H "authorization: Bearer $GRACE"
# {"projectId":1}

curl -N localhost:3000/projects/1/events -H "authorization: Bearer $GRACE"   # in another terminal

curl -s -X POST localhost:3000/projects/1/tasks -H "authorization: Bearer $ADA" \
  -H 'content-type: application/json' \
  -d '{"title":"Write the announcement","assigneeId":2,"dueAt":"2026-12-14T18:02:00Z"}'
# {"id":1,"projectId":1,"title":"Write the announcement","description":"","status":"todo","assigneeId":2,"dueAt":"2026-12-14T18:02:00.000Z",...}

# The stream prints:
# event: task.created
# id: 1
# data: {"id":1,"projectId":1,"title":"Write the announcement",...}
#
# and, at the next full minute (the task is due within REMINDER_LEAD_MINUTES):
# event: task.reminder
# data: {"id":1,"projectId":1,"title":"Write the announcement","dueAt":"2026-12-14T18:02:00.000Z","assigneeId":2}

curl -s localhost:3000/notifications -H "authorization: Bearer $GRACE"
# [{"id":1,"taskId":1,"message":"\"Write the announcement\" is due at 2026-12-14T18:02:00.000Z","createdAt":"2026-12-14T17:33:00.004Z","readAt":null}]
```

Other routes: `GET /projects`, `GET /projects/:id`,
`GET /projects/:id/tasks?status=&assigneeId=&after=&limit=`, `GET|PATCH|DELETE /tasks/:id`,
`GET|POST /tasks/:id/comments`, `POST /notifications/:id/read`, `POST /auth/signin`, `POST /auth/signout`.
`AUTH_RATE_LIMIT` (default 10 a minute) limits sign-up and sign-in per client IP.

## Test

```sh
TEST_PG_URL=postgres://postgres@localhost:5432/postgres bun test   # or, from the repository root: bun test tutorials/project-management
```

Each test app creates a migrated database of its own, `tutorial_project_mgmt_<pid>_<n>`, on that
server and drops it when it closes. Most tests run inside a transaction that rolls back
(`inRollback()` in `test/support/database.ts`, with a lock timeout, a statement timeout and a 4-second
limit per test); the live-stream and two-instance reminder tests commit for real. Without
`TEST_PG_URL` only the `ProjectEvents` unit tests run.

`bun run migrate` (and the bundled `dist/migrate.js`) validates the environment with `AppConfig`, so a
missing `DATABASE_URL` in production stops it with the app's usual `ConfigValidationError`.
