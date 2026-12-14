# 09 · Hot reload

`bun --hot` (or `bunavel start --hot`) re-evaluates every module on save in the same process: the
server socket stays open and `globalThis` is kept, but module variables and providers start over. This
sample keeps visit counts across reloads in a small `hotState()` helper on `globalThis`, and shows how
a background interval stops the previous reload's timer, since the old app is never closed.

## Run it

```sh
bun run dev           # bunavel start --hot (add --port 3001 to change the port)
bun --hot src/main.ts # the same, with Bun directly
bun src/main.ts       # no reloading; PORT defaults to 3000
bun test              # unit tests plus tests that run bun --hot on a temp copy of src/
```

## Try it

With `bun run dev` running, record two visits and look at the status:

```sh
$ curl -X POST localhost:3000/visits/home
{"page":"home","count":1}
$ curl localhost:3000/
{"version":"v1","boots":1,"visits":{"home":1},"ticks":0}
```

Now change `src/version.ts` to `export const VERSION = 'v2';` and save:

```sh
$ curl localhost:3000/
{"version":"v2","boots":2,"visits":{"home":1},"ticks":1}
```

The new code answers (`v2`), `main.ts` ran again (`boots: 2`), and the counts kept in hot state are
still there. The terminal shows one line per boot:

```text
$ bunavel start --hot
Starting 09-hot-reload: bun --hot src/main.ts
boot #1 (v1) on http://localhost:3000/
boot #2 (v2) on http://localhost:3000/
```

## What to look at

- `src/common/hot-state.ts`: `hotState(key, init)` stores values on `globalThis` under a `Symbol.for()`
  key, so a reload gets the same object back.
- `src/visits/visits.service.ts`: a provider rebuilt on each reload that points at the kept `Map`.
- `src/visits/ticker.service.ts`: `onModuleInit()` clears the previous instance's interval first;
  without it each reload would add another running interval.
- `src/main.ts`: counts boots, keeps the current app in hot state, and registers the SIGINT/SIGTERM
  handlers once; they close the current (latest) app, so only its shutdown hooks run. Apps from
  earlier reloads are never closed.

Use `--watch` (a full restart) for apps with queue workers, schedulers or open connections: under
`--hot` the previous app's connections and timers keep running unless you clean them up like this.

## Docs

- [Hot reload](/docs/recipes/hot-reload)
- [CLI usage](/docs/cli/usage)
