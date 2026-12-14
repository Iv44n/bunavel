# 41-file-storage

A files API over `Storage` from `bunavel/storage` with two named disks: `local`, a directory on this
machine, and `s3`, any S3-compatible bucket (AWS S3, R2, MinIO) through Bun's native S3 client. The
local disk is `src/storage/local-disk.ts`, a small class implementing the `Disk` interface with
`Bun.file()` and `Bun.write()`, so `FilesService` reads, writes, lists, streams and deletes on both
disks with the same calls. Only the S3 disk can hand out presigned URLs.

The local disk uses two helpers `bunavel/storage` exports for custom disks: `normalizeKey()` turns a
key into the path the S3 disk would address, and a missing file rejects with `NoSuchKeyError`, so
`FilesService` tells a missing file apart with `isNoSuchKey()` on either disk.

Docs: [File storage](/docs/application/file-storage) (`docs/content/docs/application/file-storage.mdx`).

## Run

```sh
bun src/main.ts    # local disk only, in ./storage

S3_BUCKET=bunavel-test S3_ENDPOINT=http://127.0.0.1:9095 \
S3_ACCESS_KEY_ID=minioadmin S3_SECRET_ACCESS_KEY=minioadmin bun src/main.ts   # plus an s3 disk (MinIO)
```

`PORT` defaults to 3000 and `STORAGE_DIR` to `./storage`. The bucket must exist. Every key is
prefixed with `sample-41/`, so files land under `sample-41/files/<name>` on both disks.

The routes have no guard: anyone who can reach the app can upload, read and delete files. Put
them behind authentication before exposing them.

## Try it

With both disks configured as in the second command above:

```sh
curl -X PUT localhost:3000/files/local/hello.txt -H 'content-type: text/plain' --data-binary 'Hello from bunavel'
# {"disk":"local","name":"hello.txt","size":18}

curl localhost:3000/files/local
# [{"disk":"local","name":"hello.txt","size":18}]

curl -i localhost:3000/files/local/hello.txt
# HTTP/1.1 200 OK
# Content-Type: text/plain;charset=utf-8
# X-Content-Type-Options: nosniff
# Content-Disposition: attachment; filename="hello.txt"
#
# Hello from bunavel

curl -X POST localhost:3000/files/local/hello.txt/copy/s3   # copies it to the other disk
# {"disk":"s3","name":"hello.txt","size":18}

curl -X POST localhost:3000/files/local/hello.txt/copy/local
# {"statusCode":400,"message":"Copy to another disk, not the same one"}

curl localhost:3000/files/s3/hello.txt
# Hello from bunavel

curl 'localhost:3000/files/s3/hello.txt/url?expiresIn=600'
# {"url":"http://127.0.0.1:9095/bunavel-test/sample-41/files/hello.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&...&X-Amz-Expires=600&...","expiresIn":600}

curl localhost:3000/files/local/hello.txt/url
# {"statusCode":400,"message":"The local disk can't presign"}

curl localhost:3000/files/local/nope.txt
# {"statusCode":404,"message":"No file \"nope.txt\" on local"}

curl localhost:3000/files/gcs
# {"statusCode":404,"message":"No disk \"gcs\" (disks: local, s3)"}

curl -X DELETE localhost:3000/files/s3/hello.txt   # 204
```

File names are flat (letters, digits, `.`, `_`, `-`), so a name from the URL can't reach another
folder; the local disk also refuses `.` and `..` segments (through `normalizeKey()`) and empty segments (`a//b`, the same file as `a/b` locally but another object on S3) in keys. Downloads are sent with
`content-disposition: attachment` and `x-content-type-options: nosniff`, so an uploaded HTML file
is never rendered as a page of the app.

The local disk writes each file to a temporary name and renames it into place, so a reader never
sees half a file. Its `list()` pages like S3 (`continuationToken`, `delimiter`, up to 1000 keys),
and `FilesService.list()` follows the pages.

## Test

```sh
bun test                                   # local disk e2e, LocalDisk and FilesService unit tests
TEST_S3_ENDPOINT=http://localhost:9000 TEST_S3_BUCKET=bunavel-test \
TEST_S3_ACCESS_KEY_ID=minioadmin TEST_S3_SECRET_ACCESS_KEY=minioadmin bun test   # the S3 disk too
```

The local tests write to a temporary directory. The S3 suite writes under
`sample_41_file_storage/<random>/`, downloads a file through a presigned URL, and deletes its
objects afterwards; without `TEST_S3_ENDPOINT` it is skipped.
