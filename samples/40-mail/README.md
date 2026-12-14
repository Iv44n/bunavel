# 40-mail

A cats shelter that sends email through `Mailer` from `bunavel/mail`. Signing up sends a welcome
email rendered from a React Email template (`src/emails/welcome.tsx`, passed with `template()`), and
an order sends a plain-text receipt with an attachment and an idempotency key tied to the order.
With a Redis URL, receipts go through the BullMQ `mail` queue and a worker sends them. Tests use
`testTransport()`, an in-memory outbox that records each message as a provider would get it.

Docs: [Mail](/docs/application/mail) (`docs/content/docs/application/mail.mdx`) and
[Queues](/docs/application/queues).

## Run

```sh
bun src/main.ts                                 # prints each message (logTransport)
RESEND_API_KEY=re_... bun src/main.ts           # sends through Resend
REDIS_URL=redis://localhost:6379 bun src/main.ts  # receipts are queued and sent by a worker
```

`PORT` defaults to 3000 and `MAIL_FROM` (the sender) to `Cats Shelter <hello@example.com>`.
With `NODE_ENV=production`, the app refuses to start without `RESEND_API_KEY`, so mail is never
only printed in production. The templates need `react`, `react-dom` and `react-email`; `tsconfig.json`
sets `"jsx": "react-jsx"`.

## Try it

```sh
curl -X POST localhost:3000/signup -H 'content-type: application/json' \
  -d '{"name":"Ada","email":"ada@example.com"}'
# {"email":"ada@example.com","mail":{"id":"log-1","transport":"log"}}

curl -X POST localhost:3000/orders -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","item":"Cat tree","total":89.9}'
# {"order":{"id":"9c45e277-28a5-4daa-8d83-fe0c7c6cec38","email":"ada@example.com","item":"Cat tree","total":89.9},
#  "receipt":{"queued":false,"id":"log-2","idempotencyKey":"order-9c45e277-28a5-4daa-8d83-fe0c7c6cec38-receipt"}}

curl -X POST localhost:3000/signup -H 'content-type: application/json' -d '{"name":"Ada","email":"nope"}'
# {"statusCode":400,"message":"Validation failed","issues":[{"in":"body","path":"email","message":"Invalid email address"}]}

curl 'localhost:3000/signup/preview?name=Grace'   # the rendered HTML, sent nowhere
# <!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" ...><title>Welcome to the shelter, Grace</title>...
```

The app prints what `logTransport()` would have sent:

```text
[bunavel:mail] log-1 from=Cats Shelter <hello@example.com> to=Ada <ada@example.com> subject="Welcome, Ada" [html 4.2 kB; text]
[bunavel:mail] log-2 from=Cats Shelter <hello@example.com> to=ada@example.com subject="Your receipt from Cats Shelter" [text; receipt.txt (text/plain, 62 B)]
```

With `REDIS_URL` set, the order answers right away with the job, and the worker sends it a moment
later:

```sh
curl -X POST localhost:3000/orders -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","item":"Cat tree","total":89.9}'
# {"order":{"id":"69a27c03-1a0f-45d5-9b96-05b958e8814b",...},
#  "receipt":{"queued":true,"jobId":"1","idempotencyKey":"order-69a27c03-1a0f-45d5-9b96-05b958e8814b-receipt"}}
```

## Test

```sh
bun test                                         # test transport, no service needed
TEST_REDIS_URL=redis://localhost:6379 bun test   # the queued receipt too
```

The e2e test checks the rendered welcome email (HTML and generated text), the receipt's attachment
and idempotency key, a retried 503, the preview and input validation. The queue test sends a receipt
through BullMQ with keys prefixed `sample_40_mail` and deletes them afterwards; without
`TEST_REDIS_URL` it is skipped.
