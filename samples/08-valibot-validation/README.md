# 08 · Valibot validation

Route validation with [valibot](https://valibot.dev) instead of zod. bunavel validates through the
Standard Schema interface, so valibot schemas go in the same route options and the same `Ctx` type with
no adapter. The sample uses pipes (trim, lowercase, `isoDate` then `toDate`), a `variant`, a cross-field
`partialCheck`, and query and params converted to numbers. A global filter answers invalid input as RFC
9457 problem details (`application/problem+json`).

## Run it

```sh
bun src/main.ts     # PORT defaults to 3000
bun test
```

## Try it

```sh
$ curl -X POST localhost:3000/bookings -H 'content-type: application/json' \
    -d '{"guest":" Ada ","guests":2,"checkIn":"2027-01-10","checkOut":"2027-01-13","contact":{"channel":"email","email":" Ada@Example.COM"}}'
{"id":1,"nights":3,"guest":"Ada","guests":2,"room":"standard","checkIn":"2027-01-10","checkOut":"2027-01-13","contact":{"channel":"email","email":"ada@example.com"}}

$ curl -i -X POST localhost:3000/bookings -H 'content-type: application/json' \
    -d '{"guest":"A","guests":9,"checkIn":"2027-01-13","checkOut":"2027-01-10","contact":{"channel":"sms","phone":"123"}}'
HTTP/1.1 400 Bad Request
Content-Type: application/problem+json

{"type":"https://example.com/problems/invalid-request","title":"Your request is not valid","status":400,"instance":"/bookings","invalid-params":[{"name":"body.guest","reason":"Guest name must be at least 2 characters"},{"name":"body.guests","reason":"At most 6 guests"},{"name":"body.contact.phone","reason":"Phone must look like +4915112345678"},{"name":"body.checkOut","reason":"Check-out must be after check-in"}]}

$ curl localhost:3000/bookings/1
{"id":1,"nights":3,"guest":"Ada","guests":2,"room":"standard","checkIn":"2027-01-10","checkOut":"2027-01-13","contact":{"channel":"email","email":"ada@example.com"},"reach":"ada@example.com"}

$ curl 'localhost:3000/bookings?page=0'
{"type":"https://example.com/problems/invalid-request","title":"Your request is not valid","status":400,"instance":"/bookings","invalid-params":[{"name":"query.page","reason":"Invalid value: Expected >=1 but received 0"}]}
```

## What to look at

- `src/bookings/dto/create-booking.dto.ts`: the body schema and `v.InferOutput` for the service's type.
- `src/bookings/bookings.controller.ts`: `@Post('/', { body: CreateBookingDto })` with
  `Ctx<'/', { body: typeof CreateBookingDto }>`, exactly as with zod; `ctx.body.checkIn` is a `Date`.
- `src/common/filters/problem-details.filter.ts`: `@Catch(ValidationException)` sees bunavel's
  `{ in, path, message }` issues, whatever library produced them.
- Compare with [07-zod-validation](../07-zod-validation), which shows the same ideas with zod.

## Docs

- [Validation](/docs/overview/validation#using-other-libraries)
- [Exception filters](/docs/overview/exception-filters)
