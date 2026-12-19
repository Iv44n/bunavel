# 54 · Single-file executable

A small quotes API shipped as one binary. `bunavel build --compile` bundles the app, its
dependencies and the Bun runtime into a single executable that runs on a machine with no Bun, no
`node_modules` and no sources. `--bytecode` precompiles the code for a faster start, and
`bunavel.config.ts` turns on minification (class names are kept, since DI uses them). `GET /info`
reports `Bun.isStandaloneExecutable`, so you can tell the binary from `bun src/main.ts`.

## Run it

```sh
bun src/main.ts            # from sources, on PORT (default 3000)
bun run build              # bunavel build --compile --bytecode → dist/54-single-file-executable
./dist/54-single-file-executable
PORT=0 ./dist/54-single-file-executable   # any free port; the first line says which
bun test                   # builds the binary in a temp folder, runs it and requests it
```

In standard mode the executable is named after the project folder. `--outdir <dir>` writes it
elsewhere (the test uses a temp folder), and `--target bun-linux-x64-musl` (or another
`bun-<os>-<arch>` target) cross-compiles, for a container image for example. The binary reads `.env`
from its working directory at startup; `tsconfig.json`, `package.json` and `bunavel.config.ts` are
only used at build time.

## Try it

```sh
$ bun run build
$ bunavel build --compile --bytecode
  dist/54-single-file-executable  135.9 MB
Built 54-single-file-executable (executable) in 331 ms → dist/54-single-file-executable

$ ./dist/54-single-file-executable
Quotes API on http://localhost:3000/
```

```sh
$ curl localhost:3000/info
{"app":"quotes","standalone":true,"bun":"1.5.0"}

$ curl localhost:3000/quotes/1
{"id":1,"text":"Simplicity is prerequisite for reliability.","author":"Edsger Dijkstra"}

$ curl -X POST localhost:3000/quotes -H 'content-type: application/json' -d '{"text":"Ship it.","author":"Ada"}'
{"id":3,"text":"Ship it.","author":"Ada"}

$ curl -X POST localhost:3000/quotes -H 'content-type: application/json' -d '{"text":""}'
{"statusCode":400,"message":"Validation failed","issues":[{"in":"body","path":"text","message":"Too small: expected string to have >=1 characters"},{"in":"body","path":"author","message":"Invalid input: expected string, received undefined"}]}

$ curl localhost:3000/quotes/9
{"statusCode":404,"message":"Quote 9 not found"}
```

## Where to look

- `package.json`: the `build` script, and `start:prod` running the binary.
- `bunavel.config.ts`: build defaults (`build.minify`); flags on the command line win.
- `test/executable.e2e.test.ts`: `bun run build --outdir <temp>`, then `Bun.spawn` of the binary
  with `PORT=0`, reading its URL from stdout, requests, and a clean exit on `SIGTERM`.

Docs: [Deployment](/docs/deployment#single-file-executable), [CLI usage](/docs/cli/usage#build),
[CLI overview](/docs/cli/overview).
