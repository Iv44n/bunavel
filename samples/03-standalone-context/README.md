# 03 · Standalone context

A command-line notes tool built on `Bunavel.createApplicationContext()`: the app boots with every
provider and lifecycle hook but no HTTP server. Each run boots the context, runs one command against
`NotesService`, and `await using` closes the context at the end, whose `onApplicationShutdown` hook
writes the notes to a JSON file.

## Run it

```sh
bun src/main.ts add buy milk   # no server and no PORT: one command per run
bun test
```

Notes go to `NOTES_FILE`, by default `bunavel-sample-notes.json` in the OS temp folder.

## Try it

```sh
$ bun src/main.ts add buy milk
added #1: buy milk
$ bun src/main.ts add call the vet
added #2: call the vet
$ bun src/main.ts done 1
completed #1
$ bun src/main.ts list
[x] #1 buy milk
[ ] #2 call the vet
$ bun src/main.ts stats
2 notes, 1 done, 1 open
$ bun src/main.ts done 9
no note #9          # on stderr, exit code 1
```

## What to look at

- `src/main.ts`: `await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false })`,
  then `ctx.get(NotesService)` through `runCommand()`.
- `src/notes/notes.store.ts`: `onModuleInit()` loads the file at boot, `onApplicationShutdown()` saves it
  when the context closes.
- `test/notes.e2e.test.ts`: boots the context in-process, checks the file is written only on
  `close()`, and runs the CLI as separate processes with `Bun.spawnSync`.

## Docs

- [Standalone applications](/docs/standalone-applications)
- [Lifecycle events](/docs/fundamentals/lifecycle-events)
