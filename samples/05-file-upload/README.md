# 05 · File upload

Multipart uploads declared on the route. `POST /photos` takes one image (type, extension and size
checked by `UploadedFile()`) plus text fields validated by a zod schema; `POST /photos/album` takes
1 to 5 images under one field and an optional cover with `UploadedFiles()`. Files are stored under a
`randomFilename()` (UUIDv7 plus extension), never the client's name, and `GET /photos/:name` streams
one back.

## Run it

```sh
bun src/main.ts     # PORT defaults to 3000; files go to UPLOAD_DIR (default: OS temp folder)
bun test
```

## Try it

```sh
$ curl -F photo=@cat.png -F caption='Tom asleep' -F tags=sleepy localhost:3000/photos
{"name":"01a274c3-7b5c-7283-92f5-c92ba6a41fe7.png","size":68,"type":"image/png","originalName":"cat.png","caption":"Tom asleep","tags":["sleepy"]}

$ curl -F photo=@notes.txt localhost:3000/photos
{"statusCode":400,"message":"Validation failed","issues":[{"in":"files","path":"photo","message":"File type 'text/plain' is not accepted (expected image/*)"},{"in":"files","path":"photo","message":"File extension '.txt' is not accepted (expected .png, .jpg, .jpeg)"}]}

$ curl -F photos=@cat.png -F photos=@cat.png localhost:3000/photos/album
{"photos":[{"name":"01a274c3-7b70-7006-8c0b-a54381b1961f.png","size":68,"type":"image/png","originalName":"cat.png"},{"name":"01a274c3-7b70-7007-a98e-840162e7883b.png","size":68,"type":"image/png","originalName":"cat.png"}],"cover":null}

$ curl -s -o /dev/null -w '%{http_code} %{content_type} %{size_download}\n' \
    localhost:3000/photos/01a274c3-7b5c-7283-92f5-c92ba6a41fe7.png
200 image/png 68
```

A file over 1 MB or more than 5 album photos answers `413`, and a body that isn't multipart `415`.
`types` checks the type the client sends for the file and, when Bun knows the name's extension, that
extension's type too; `extensions` checks the name. Neither proves what the bytes are, so check them
when that matters.

## What to look at

- `src/photos/dto/upload-photo.dto.ts`: the `files` specs and the text-field schema.
- `src/photos/photos.controller.ts`: `Ctx<'/', { files: typeof PhotoFiles; body: typeof PhotoFields }>`
  types `ctx.files.photo` as `File` and `ctx.files.cover` as `File | undefined`.
- `test/photos.e2e.test.ts`: uploads built with `FormData` and sent through `request(app)`.

## Docs

- [File upload](/docs/http/file-upload)
- [File storage](/docs/application/file-storage) to write uploads to S3, R2 or MinIO instead
