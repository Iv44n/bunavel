# E-commerce backend

A shop API on Postgres with [Drizzle ORM](https://orm.drizzle.team) on `Bun.sql`
(`bunavel/drizzle`): customer and staff roles, a staff-managed
catalog with prices in integer cents, carts, a checkout that locks product rows so concurrent
orders can't oversell, cancellations that restock, and shipping. Sign-up and sign-in are
rate-limited with `bunavel/throttler`.

The tutorial that builds it step by step: [E-commerce backend](/docs/tutorials/ecommerce)
(`docs/content/docs/tutorials/ecommerce.mdx`).

## Run

```sh
cp .env.example .env   # then set DATABASE_URL and a real STAFF_PASSWORD (12+ characters)
bun run migrate        # applies the migrations in drizzle/
bun src/main.ts        # or: bun run start:dev
```

`DATABASE_URL` defaults to `postgres://bunavel:bunavel@localhost:5432/bunavel` and `PORT` to 3000.
The schema is `src/database/schema.ts`; after changing it, `bun run db:generate` (drizzle-kit)
writes the next migration into `drizzle/`, and `bun run migrate` applies it.

## Try it

```sh
curl -X POST localhost:3000/auth/register -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"correct-horse-battery"}'
# {"id":2,"email":"ada@example.com","role":"customer"}

curl -X POST localhost:3000/auth/login -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"correct-horse-battery"}'
# {"token":"hVtud5TrwZIYLsCcjd3RdBa0NZHUsqTF98sA6wGPFj0","user":{"id":2,"email":"ada@example.com","role":"customer"}}

# As staff (STAFF_EMAIL / STAFF_PASSWORD):
curl -X POST localhost:3000/products -H "authorization: Bearer $STAFF" -H 'content-type: application/json' \
  -d '{"sku":"MUG-01","name":"Mug","description":"Stoneware, 350 ml","priceCents":1250,"stock":10}'
# {"id":1,"sku":"MUG-01","name":"Mug","description":"Stoneware, 350 ml","priceCents":1250,"stock":10,"active":true}

curl -X PUT localhost:3000/cart/items/1 -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"quantity":2}'
# {"items":[{"productId":1,"name":"Mug","unitPriceCents":1250,"quantity":2,"lineTotalCents":2500}],"subtotalCents":2500,"currency":"USD"}

curl -X POST localhost:3000/orders/checkout -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"shippingAddress":{"name":"Ada Lovelace","line1":"12 St James Square","city":"London","postalCode":"SW1Y 4JH","country":"GB"}}'
# {"id":1,"userId":2,"status":"placed","subtotalCents":3399,"shippingCents":499,"totalCents":3898,...}

curl -X POST localhost:3000/orders/2/ship -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"carrier":"UPS","trackingNumber":"1Z999AA10123456784"}'
# {"statusCode":403,"message":"Missing role"}
```

(The checkout above had a green tea in the cart too; the tutorial shows the whole session.)

## Test

```sh
TEST_PG_URL=postgres://bunavel:bunavel@localhost:5432/bunavel bun test
```

The tests create a database named `example_ecommerce_test_<pid>` on that server, apply the
migrations, and drop it at the end (run from this folder, `bunfig.toml` preloads `test/setup.ts`
so all files share it; from elsewhere each file makes its own). Each test runs in a transaction
that rolls back (`test/support/test-transaction.ts`); `races.e2e.test.ts` commits for real,
because row locks only show between separate transactions. Without `TEST_PG_URL` only
`money.test.ts` and `config.test.ts` run.

## Build

```sh
bun run build                                  # dist/main.js and dist/migrate.js
DATABASE_URL=postgres://... bun dist/migrate.js # before starting a new version
NODE_ENV=production DATABASE_URL=postgres://... bun dist/main.js
```

The migrations run as their own step, not at boot. `DATABASE_URL` is required when
`NODE_ENV=production`.

## Docker

`Dockerfile` builds the bundle into an `oven/bun` image with `bun install --frozen-lockfile`, so
it needs a `bun.lock`. This folder has none (it runs from the bunavel workspace); in your own copy,
run `bun install` once to create it. The image holds `drizzle/` too: run
`bun dist/migrate.js` in it as a release step.
