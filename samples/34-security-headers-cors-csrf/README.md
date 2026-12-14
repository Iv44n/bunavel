# 34 · Security headers, CORS and CSRF

The three browser-facing protections together, set up in one place
([src/security.ts](./src/security.ts)). `enableCors()` lets one single-page app on another origin of
the same site (say `app.example.com` calling `api.example.com`) call the API with its session cookie,
`useSecurityHeaders()` sends a Content Security Policy (with a per-response nonce for an inline script),
HSTS and the rest, and `useCsrf()` refuses cross-site writes and asks for a signed token as well. Each
one's headers also reach the responses another refused: the SPA can read a CSRF 403. A server-rendered
form posts a hidden `_csrf` field, the SPA sends `X-CSRF-Token`, a webhook skips CSRF with
`@SkipCsrf()` and checks its own HMAC signature in constant time, and `@Cors(false)` keeps one route
from every other origin.

The SPA has to be on the same site: browsers don't send `SameSite=Lax` cookies on cross-site requests.
Locally, `http://localhost:5173` and `http://localhost:3000` are the same site, since ports don't count.

## Run it

```sh
bun src/main.ts    # http://localhost:3000
bun test
```

| Variable         | Default                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------- |
| `SPA_ORIGIN`     | `http://localhost:5173`                                                                  |
| `CSRF_SECRET`    | unset: a random per-process secret in development; the app refuses to boot in production |
| `WEBHOOK_SECRET` | a development value outside production; required in it                                   |

## Try it

Every response carries the security headers:

```sh
curl -i http://localhost:3000/api/notes
```

```text
HTTP/1.1 200 OK
Content-Type: application/json;charset=utf-8
Strict-Transport-Security: max-age=63072000; includeSubDomains
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: no-referrer
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
X-DNS-Prefetch-Control: off
X-XSS-Protection: 0
Content-Security-Policy: default-src 'self'; base-uri 'self'; font-src 'self' https: data:; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; object-src 'none'; script-src 'self'; script-src-attr 'none'; style-src 'self' https: 'unsafe-inline'; upgrade-insecure-requests
Vary: Origin
origin-agent-cluster: ?1
x-download-options: noopen
x-permitted-cross-domain-policies: none
Date: Mon, 14 Dec 2026 14:09:08 GMT
Content-Length: 2

[]
```

A preflight from the SPA's origin:

```sh
curl -i -X OPTIONS http://localhost:3000/api/notes -H 'origin: http://localhost:5173' \
  -H 'access-control-request-method: POST' -H 'access-control-request-headers: content-type,x-csrf-token'
```

```text
HTTP/1.1 204 No Content
Vary: Origin, Access-Control-Request-Headers
Access-Control-Allow-Origin: http://localhost:5173
Access-Control-Allow-Credentials: true
Access-Control-Allow-Methods: GET,HEAD,PUT,PATCH,POST,DELETE
Access-Control-Max-Age: 600
Access-Control-Allow-Headers: content-type,x-csrf-token
```

A write from another site is refused. From the SPA without a token it is refused too, with CORS headers
the SPA can read; with the token and its cookie it goes through:

```sh
curl -X POST http://localhost:3000/api/notes -H 'content-type: application/json' \
  -H 'origin: https://evil.example' -H 'sec-fetch-site: cross-site' -d '{"text":"hi"}'
curl -i -X POST http://localhost:3000/api/notes -H 'content-type: application/json' \
  -H 'origin: http://localhost:5173' -H 'sec-fetch-site: same-site' -d '{"text":"hi"}'
curl -c jar.txt http://localhost:3000/api/csrf
curl -b jar.txt -X POST http://localhost:3000/api/notes -H 'content-type: application/json' \
  -H 'origin: http://localhost:5173' -H 'sec-fetch-site: same-site' \
  -H 'x-csrf-token: <the token>' -d '{"text":"hi"}'
```

```text
{"statusCode":403,"message":"CSRF check failed: cross-origin request","reason":"cross-origin"}
HTTP/1.1 403 Forbidden
Access-Control-Allow-Origin: http://localhost:5173
{"statusCode":403,"message":"CSRF check failed: token missing","reason":"token-missing"}
{"token":"AAABonTnp0kcI0CrxKlTGLMUHJ4ojagTAAAAAAUmXACJ8wRgeOiC3ZMU0JkbgHjuEpEs9SrRqE9oMaxwEel3yg"}
{"id":1,"text":"hi"}
```

Open `http://localhost:3000/` in a browser for the server-rendered form: its inline script runs because
it carries the response's CSP nonce, and the form posts its hidden `_csrf` field.

The webhook here checks only the signature. For replay protection and timestamps, use
`bunavel/webhooks` (see [Receiving webhooks](/docs/http/webhooks-receiving)).

## Docs

- [Security headers](/docs/security/security-headers)
- [CORS](/docs/security/cors)
- [CSRF protection](/docs/security/csrf)
- [Receiving webhooks](/docs/http/webhooks-receiving)
