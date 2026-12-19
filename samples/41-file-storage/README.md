# 41-file-storage

A files API over `Storage` from `bunavel/storage` with two named disks: `local`, a directory on this
machine, and `s3`, any S3-compatible bucket (AWS S3, R2, MinIO) through Bun's native S3 client. The
local disk is the built-in `LocalDisk`, which gives a directory the S3 disk's semantics (a missing
key rejects with `NoSuchKey`, `list()` pages like S3), so `FilesService` reads, writes, lists,
streams and deletes on both disks with the same calls, and tells a missing file apart with
`isNoSuchKey()` on either.

Both disks hand out signed download URLs. The bucket serves the S3 disk's. The local disk is created
with `new LocalDisk({ root, url, secret })`, and `StorageModule` serves its URLs on the path of `url`
(`/downloads` here), without a controller of the app's.

Docs: [File storage](/docs/application/file-storage) (`docs/content/docs/application/file-storage.mdx`).

## Run

```sh
bun src/main.ts    # local disk only, in ./storage

S3_BUCKET=bunavel-test S3_ENDPOINT=http://127.0.0.1:9095 \
S3_ACCESS_KEY_ID=minioadmin S3_SECRET_ACCESS_KEY=minioadmin bun src/main.ts   # plus an s3 disk (MinIO)
```

`PORT` defaults to 3000 and `STORAGE_DIR` to `./storage`. The bucket must exist. Every key is
prefixed with `sample-41/`, so files land under `sample-41/files/<name>` on both disks.

The local disk's signed URLs point at `PUBLIC_URL/downloads` (`PUBLIC_URL` defaults to
`http://localhost:$PORT`) and are signed with `STORAGE_URL_SECRET`, at least 32 characters. Without
it the app makes a random secret at startup, so links stop working when the app restarts.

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

curl 'localhost:3000/files/local/hello.txt/url?expiresIn=600'
# {"url":"http://localhost:3000/downloads/sample-41/files/hello.txt?expires=1797696422&disposition=attachment%3B+filename%3D%22hello.txt%22&signature=2820...","expiresIn":600}

curl -i '<that url>'   # served by StorageModule, not by FilesController
# HTTP/1.1 200 OK
# Cache-Control: private, max-age=0
# Content-Type: text/plain;charset=utf-8
# ETag: "833df350b5d53c2d680c7a7dbd28e6bc"
# Last-Modified: Sat, 19 Dec 2026 15:57:02 GMT
# X-Content-Type-Options: nosniff
# Content-Disposition: attachment; filename="hello.txt"
# Accept-Ranges: bytes
# content-length: 18
#
# Hello from bunavel

curl -H 'range: bytes=0-4' '<that url>'
# Hello

curl localhost:3000/files/local/nope.txt
# {"statusCode":404,"message":"No file \"nope.txt\" on local"}

curl localhost:3000/files/gcs
# {"statusCode":404,"message":"No disk \"gcs\" (disks: local, s3)"}

curl -X DELETE localhost:3000/files/s3/hello.txt   # 204
```

File names are flat (letters, digits, `.`, `_`, `-`), so a name from the URL can't reach another
folder; `LocalDisk` also refuses any key that would leave its root (`..`, absolute paths, a symlink
out). Downloads, proxied or through a signed URL, are sent with `content-disposition: attachment`
and `x-content-type-options: nosniff`, so an uploaded HTML file is never rendered as a page of the
app.

A signed URL opens one file until it expires. Changing its path, expiry or disposition answers 403,
as does an expired URL, and a deleted file answers 404. The local disk's route answers conditional
requests (ETag, Last-Modified) and `Range`, so downloads can resume.

`LocalDisk` writes each file to a temporary file under `<root>/.bunavel/tmp` and renames it into
place, so a reader never sees half a file. Its `list()` pages like S3 (`continuationToken`,
`delimiter`, up to 1000 keys), and `FilesService.list()` follows the pages.

## Test

```sh
bun test                                   # local disk e2e and FilesService unit tests
TEST_S3_ENDPOINT=http://localhost:9000 TEST_S3_BUCKET=bunavel-test \
TEST_S3_ACCESS_KEY_ID=minioadmin TEST_S3_SECRET_ACCESS_KEY=minioadmin bun test   # the S3 disk too
```

The local tests write to a temporary directory and download files through signed URLs, ranges,
changed and expired links included. The S3 suite writes under `sample_41_file_storage/<random>/`,
downloads a file through a presigned URL, and deletes its objects afterwards; without
`TEST_S3_ENDPOINT` it is skipped.
