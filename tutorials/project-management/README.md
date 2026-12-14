# project-management

A REST API for projects, invitations, tasks and comments on PostgreSQL. Sign-up and sign-in are
rate-limited, members join by accepting an invitation, and everyone in a project sees changes live over
Server-Sent Events (a stream ends when its session signs out). A `@Cron()` job reminds assignees of tasks
falling due, claiming each task in one SQL statement so several instances never send a reminder twice. The tutorial that builds it step by step is
[Project-management API](/docs/tutorials/project-management)
(`docs/content/docs/tutorials/project-management.mdx`).

## Run

```sh
cp .env.example .env          # DATABASE_URL defaults to postgres://bunavel:bunavel@localhost:5432/project_management
bun run start:dev             # http://localhost:3000
```

The tables are created at boot. In production (`NODE_ENV=production`) `DATABASE_URL` is required.

## Try it

```sh
curl -s -X POST localhost:3000/auth/signup -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","name":"ada","password":"correct horse battery"}'
# {"token":"9o3qimoVi7yhDpNrSs6nzBpXZQIF0YzJcDxI-FAza74","user":{"id":1,"name":"ada","email":"ada@example.com"}}

curl -s -X POST localhost:3000/projects -H "authorization: Bearer $ADA" \
  -H 'content-type: application/json' -d '{"name":"Launch"}'
# {"id":1,"name":"Launch","createdAt":"2026-12-14T15:19:45.227Z","role":"owner"}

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
  -d '{"title":"Write the announcement","assigneeId":2,"dueAt":"2026-12-14T15:50:00Z"}'
# {"id":1,"projectId":1,"title":"Write the announcement","description":"","status":"todo","assigneeId":2,"dueAt":"2026-12-14T15:50:00.000Z",...}

# The stream prints:
# event: task.created
# id: 1
# data: {"id":1,"projectId":1,"title":"Write the announcement",...}
#
# and, at the next full minute (the task is due within REMINDER_LEAD_MINUTES):
# event: task.reminder
# data: {"id":1,"projectId":1,"title":"Write the announcement","dueAt":"2026-12-14T15:50:00.000Z","assigneeId":2}

curl -s localhost:3000/notifications -H "authorization: Bearer $GRACE"
# [{"id":1,"taskId":1,"message":"\"Write the announcement\" is due at 2026-12-14T15:50:00.000Z","createdAt":"2026-12-14T15:21:00.011Z","readAt":null}]
```

Other routes: `GET /projects`, `GET /projects/:id`,
`GET /projects/:id/tasks?status=&assigneeId=&after=&limit=`, `GET|PATCH|DELETE /tasks/:id`,
`GET|POST /tasks/:id/comments`, `POST /notifications/:id/read`, `POST /auth/signin`, `POST /auth/signout`.
`AUTH_RATE_LIMIT` (default 10 a minute) limits sign-up and sign-in per client IP.

## Test

```sh
TEST_PG_URL=postgres://postgres@localhost:5432/postgres bun test
```

The e2e tests create a database named `example_project_management_<file>_<pid>` on that server and drop
it afterwards; without `TEST_PG_URL` they are skipped and only the `ProjectEvents` unit tests run.
