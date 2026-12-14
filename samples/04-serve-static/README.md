# 04 · Static files

Serves a small site from `public/` at the root and a second folder, `downloads/`, under `/downloads`,
with `app.useStaticAssets()`. Routes take precedence over files, so the page's script can fetch
`/api/time`. Once the app listens, Bun answers each file natively (no JavaScript per request) with an
`ETag`, `Last-Modified`, range requests and 304s.

## Run it

```sh
bun src/main.ts     # PORT defaults to 3000; open http://localhost:3000/
bun test
```

## Try it

```sh
$ curl -i localhost:3000/downloads/price-list.txt
HTTP/1.1 200 OK
Cache-Control: public, max-age=0
Content-Type: text/plain;charset=utf-8
ETag: W/"16-1a274c1bb59"
last-modified: Mon, 14 Dec 2026 13:33:03 GMT
content-length: 22

tuna 3.50
salmon 4.20

$ curl -i -H 'range: bytes=0-3' localhost:3000/downloads/price-list.txt
HTTP/1.1 206 Partial Content
Content-Type: text/plain;charset=utf-8
content-range: bytes 0-3/22
accept-ranges: bytes
content-length: 4

tuna

$ curl localhost:3000/api/time
{"now":"2026-12-14T13:33:39.419Z"}

$ curl localhost:3000/missing.png
{"statusCode":404,"message":"Not Found"}
```

## What to look at

- `src/app.setup.ts`: both `useStaticAssets()` calls, with the folders resolved from `import.meta.dir`
  so the app works from any working directory (and from a bundle). `main.ts` and the tests share it.
- `test/static.e2e.test.ts`: content types, the prefix, precedence, 304 revalidation and refused
  traversal through `request(app)`, then the native routes and a range request on a real
  `listen(0)` server.

## Docs

- [Static files](/docs/http/static-files)
- [Deployment](/docs/deployment) for resolving the folder in bundles and executables
