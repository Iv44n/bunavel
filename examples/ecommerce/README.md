# E-commerce backend

A shop API on Postgres (`Bun.sql` through `bunavel/sql`): customer and staff roles, a staff-managed
catalog with prices in integer cents, carts, a checkout that locks product rows so concurrent
orders can't oversell, cancellations that restock, and shipping. Sign-up and sign-in are
rate-limited with `bunavel/throttler`.

The tutorial that builds it step by step: [E-commerce backend](/docs/tutorials/ecommerce)
(`docs/content/docs/tutorials/ecommerce.mdx`).

## Run

```sh
cp .env.example .env   # then set DATABASE_URL and a real STAFF_PASSWORD (12+ characters)
bun src/main.ts        # or: bun run start:dev
```

`DATABASE_URL` defaults to `postgres://bunavel:bunavel@localhost:5432/bunavel` and `PORT` to 3000.
The schema (`src/database/schema.sql`) is created at boot.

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

Each e2e file creates a database named `example_ecommerce_<file>_<pid>` on that server and drops
it afterwards. Without `TEST_PG_URL` they are skipped and only `money.test.ts` and `config.test.ts` run.

## Build

```sh
bun run build && NODE_ENV=production bun dist/main.js
```

The schema is imported as text, so `dist/main.js` is self-contained. `DATABASE_URL` is required
when `NODE_ENV=production`.

## Docker

`Dockerfile` builds the bundle into an `oven/bun` image with `bun install --frozen-lockfile`, so
it needs a `bun.lock`. This folder has none (it runs from the bunavel workspace); in your own copy,
run `bun install` once to create it.
