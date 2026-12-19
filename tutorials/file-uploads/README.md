# file-uploads

A file upload service: each user uploads files, lists and downloads their own, shares them through
links that expire, and stays within a storage quota. File bytes go to a directory on this machine
(the built-in `LocalDisk`) or to an S3-compatible bucket (AWS S3, R2, MinIO) through
`bunavel/storage`; file records live in SQLite (`bun:sqlite`). Users are identified by signed
bearer tokens, and every API route is rate limited. Download links are the disk's own signed URLs:
`StorageModule` serves them under `/links` on the local disk, and the bucket serves them on S3.

The step-by-step tutorial that builds it: [File upload service](/docs/tutorials/file-uploads)
(`docs/content/docs/tutorials/file-uploads.mdx`).

## Run it

```sh
cp .env.example .env    # then set APP_SECRET to a long random value
bun run start:dev       # http://localhost:3000, data in ./data
bun run token ada       # an API token for the user "ada" (at most 90 days)
```

| Variable         | Default                        | What it does                                       |
| ---------------- | ------------------------------ | -------------------------------------------------- |
| `APP_SECRET`     | a dev value; required in prod  | Signs API tokens and download links (32+ chars).   |
| `PUBLIC_URL`     | `http://localhost:$PORT`; prod | The base URL of local-disk download links.         |
| `DATABASE_PATH`  | `data/files.sqlite`            | The SQLite database.                               |
| `STORAGE_DRIVER` | `local`                        | `local` (`STORAGE_DIR`) or `s3` (`S3_*` variables) |
| `STORAGE_DIR`    | `data/files`                   | Where the local driver writes files.               |
| `STORAGE_PREFIX` | empty                          | Prepended to every storage key.                    |
| `QUOTA_BYTES`    | `10485760` (10 MB)             | Bytes each user may store.                         |
| `RATE_LIMIT`     | `120`                          | Requests per client, route and minute.             |
| `TRUST_PROXY`    | `0`                            | Proxies whose `X-Forwarded-For` is trusted.        |

## Try it

```sh
TOKEN=$(bun run --silent token ada)
curl localhost:3000/files -H "authorization: Bearer $TOKEN" -F file=@hello.txt
curl localhost:3000/files -H "authorization: Bearer $TOKEN"
curl localhost:3000/files/usage -H "authorization: Bearer $TOKEN"
curl localhost:3000/files/<id> -H "authorization: Bearer $TOKEN"
curl -X POST localhost:3000/files/<id>/links -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"expiresIn":600}'
curl -X DELETE localhost:3000/files/<id> -H "authorization: Bearer $TOKEN"
```

The tutorial shows each response.

## Test

```sh
bun test                                   # everything on the local disk, no services needed
TEST_S3_ENDPOINT=http://localhost:9000 TEST_S3_BUCKET=bunavel-test \
TEST_S3_ACCESS_KEY_ID=minioadmin TEST_S3_SECRET_ACCESS_KEY=minioadmin bun test   # plus S3
```

The S3 suite writes under `example_file_uploads/<random>/` in the bucket and deletes what it wrote;
without `TEST_S3_ENDPOINT` it is skipped.

## Deploy

`bun run build` bundles the app into `dist/main.js`; the `Dockerfile` builds and runs that bundle
with `/app/data` as a volume. In production (`NODE_ENV=production`) the app refuses to start
without `APP_SECRET` and `PUBLIC_URL`.

Tokens and links can't be revoked one by one: rotating `APP_SECRET` revokes every token, and every
link on the local disk (S3 links are signed with the bucket's keys and last at most seven days).
Keep tokens short-lived, or add a token id and a deny-list (see the tutorial).

## Docs

- [File storage](/docs/application/file-storage) (`LocalDisk` and its signed URLs)
- [File upload](/docs/http/file-upload)
- [Authentication](/docs/security/authentication)
- [Rate limiting](/docs/security/rate-limiting)
- [Testing](/docs/fundamentals/testing)
- [Deployment](/docs/deployment)
