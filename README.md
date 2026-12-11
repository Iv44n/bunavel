# bunavel

Prototype of a decorator, module and DI framework built directly on Bun primitives.

- **Routing:** every controller route compiles at boot to one flat function, handed to `Bun.serve({ routes })` so Bun's native router does the matching.
- **DI:** modules (imports, exports, global, dynamic `forRoot`), with Angular-style `inject()`. No `reflect-metadata`, no `experimentalDecorators`; uses TC39 standard decorators.
- **Per request:** one `Context` allocation. Stages a route doesn't use don't exist in its compiled function. Fully synchronous routes allocate no Promises.
- **Validation:** Standard Schema, so zod, valibot or arktype work. `Ctx<'/users/:id', { body: typeof Schema }>` types the handler, and a mismatch is a compile error.
- **Guards, interceptors, filters:** guards, onion-style async interceptors (no RxJS), and exception filters with selection cached per error type. Also `SetMetadata` and lifecycle hooks.
- **Testing:** `bunavel/testing` has `Test.createTestingModule()` (provider, guard, interceptor, filter and module overrides, `useMocker`, `resolve()` for scoped providers) and a fetch-native `request(app)` helper. No port, no supertest.
- **CLI:** `bunavel new`, `generate`, `start`, `build` and `info`, with generators and a monorepo mode. It runs your code with Bun directly and bundles with `Bun.build`; there's no compile step.

## CLI

The `bunavel` package ships the `bunavel` bin, so one install gives you the framework and the CLI:

```sh
bunx bunavel new shop          # scaffold, git init, bun install
cd shop
bun run start:dev              # bunavel start --watch
bunavel g resource products    # CRUD module, controller, service, zod DTOs and specs, registered in AppModule
bun test && bun run typecheck  # bun test, bun check
bunavel build --compile --minify --bytecode && ./dist/shop
```

| Command                             | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new <name>` (`n`)                  | A standard-mode app: `package.json`, `tsconfig.json` (TC39 decorators, no `experimentalDecorators`), `bunavel.config.ts`, `src/main.ts`, `app.module.ts`, a controller, a service, a spec and an e2e spec. `--skip-install` (`-s`), `--skip-git` (`-g`), `--package-manager` (`-p`, default `bun`), `--skip-tests` (`-t`), `--directory`, `--dry-run` (`-d`). `new @acme/shop` names the package `@acme/shop` in `./shop`. Dependencies: `bunavel` at the framework's version, `zod` and `@types/bun` at `latest`, and no `typescript` (`bun check` type-checks without it). Inside an existing git repository it skips `git init`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `generate <schematic> <name>` (`g`) | Writes files and adds the class to the nearest module. `--path`, `--flat`/`--no-flat`, `--spec`/`--no-spec`, `--dry-run` (`-d`: the file tree plus a diff of every edited file), `--project` (`-p`), `--skip-import`, `--scope` (libraries).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `start [project]`                   | `bun <entry>`, no build. `--watch` (`-w`, `bun --watch`: restarts the process), `--hot` (`bun --hot`: re-evaluates modules, keeps the server and `globalThis`), `--debug[=host:port]` (`-d`, `bun --inspect`; `--debug 9229` works too), `--env-file` (repeatable, relative to where you run it; it replaces `.env` as with `bun --env-file`, and a missing file is an error), `--port`, `--no-clear-screen`. Short flags combine (`-wd`). The app's process loads its env files itself; the bin runs as `bun --no-env-file` (its shebang, honoured by `node_modules/.bin`, `bunx` and `bun run`), so the CLI loads none of its own, and variables set in the shell always pass through. Arguments after `--` go to the app. Ctrl-C reaches the app, which shuts down through its hooks: in a terminal the CLI never forwards SIGINT (the terminal already signals the app); without one (a supervisor signalling the CLI alone) it forwards it once. `enableShutdownHooks()` treats a second signal within 1.5 s as a wait for the shutdown already running; a later one force-quits (see **Shutdown**). |
| `build [project]`                   | `Bun.build` with `target: 'bun'` and ESM, into `dist/` (`dist/apps/<project>` in a monorepo). `--minify` (keeps class names: DI errors and decorator keys use them), `--sourcemap[=linked\|external\|inline]`, `--outdir` (relative to where you run it; `build.outdir` in the config is relative to the workspace root), `--compile` (single executable), `--target bun-linux-x64` (cross-compile, with `--compile`; any `bun-<os>-<arch>[-baseline\|-modern][-glibc\|-musl]` Bun accepts), `--bytecode` (with `--compile`: Bun precompiles ESM only inside an executable, and `main.ts` uses top-level `await`), `--aot` (experimental: machine code, with `--aot-harden`, `--aot-order`, `--aot-record-order`, `--explain` and `--trim`; see **Ahead-of-time compilation**), `--all` (every app). `build.assets` copies files next to the output (see below).                                                                                                                                                                                                                                          |
| `info` (`i`)                        | Bun, OS and every bunavel package version the project resolves.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `completion [shell]`                | Prints the completion script for `bash`, `zsh`, `fish` or `powershell` (from `$SHELL` when not given); `--install` adds a line that loads it to your shell startup file. See **Help, suggestions and completion** below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

**Schematics** (aliases in brackets): `module` (`mo`), `controller` (`co`), `service` (`s`, `provider`), `resource` (`res`), `guard` (`gu`), `interceptor` (`itc`), `pipe` (`pi`), `filter` (`f`), `middleware` (`mi`), `decorator` (`d`), `gateway` (`ga`, mounted at `/ws/<name>` so it never collides with a controller of the same name), `app`, `library` (`lib`), and for bunavel's own packages: `processor` (`queue`: a typed `defineQueue` and its `@Processor`), `listener` (`event`: `@OnEvent`), `task` (`cron`: `@Cron`), `health` (`indicator`: a `custom()` check) and `mail` (`email`: a React Email template in `src/emails`). bunavel has no pipe classes, since a route's Standard Schema validates and transforms its input, so `generate pipe` writes a reusable zod schema to pass as `@Get('/:id', { params: ParseIdPipe })`. `resource` follows the same convention: `CreateXDto` is a zod schema and its type (`z.output`), used as `@Post('/', { body: CreateXDto })` with `Ctx<'/', { body: typeof CreateXDto }>`.

**Help, suggestions and completion.** Help is generated from each command's spec, so it can't drift from what the command accepts. `bunavel --help` lists the commands by group; `bunavel <command> --help` (or `bunavel help <command>`) shows the usage line, the arguments, every option with its short flag, value name, choices and default, the aliases and examples, and `generate --help` lists every schematic with its aliases. It wraps to the terminal width (80 when output isn't a terminal). Colour is used only on a terminal, and not with `NO_COLOR` or `TERM=dumb`; `FORCE_COLOR` turns it on when output is piped. stdout and stderr decide separately. Mistakes get a suggestion and exit with code 1, with the usage line and where to look next:

```text
$ bunavel genrate service users
Unknown command "genrate". Did you mean "generate"?
$ bunavel start --watc
Unknown option --watc. Did you mean --watch?
$ bunavel g contoller cats
Unknown schematic "contoller". Did you mean "controller"?
$ bunavel build --sourcemap=extrnal
--sourcemap must be one of none, linked, external, inline (got "extrnal"). Did you mean "external"?
```

Suggestions use the Damerau-Levenshtein distance with commander's cutoffs (at most 2 edits and more than 40% similar, aliases included), tightened for short words: one edit per three letters typed, and one edit at most for names of three letters or fewer. So `test` doesn't suggest `task`, and input that isn't close to anything gets no guess. Input that starts exactly one name suggests it (`--dry` → `--dry-run`). Tab completion covers commands and aliases, the options of the current command (minus those already given, unless repeatable), the choices of an option, schematic names after `generate`, project names from the monorepo config (`start`/`build` offer apps, `--project` every project), and file or folder paths where the value is one (`--env-file`, `--config`, `--outdir`, and the app's arguments after `--`). Set it up once:

```sh
bunavel completion --install   # detects your shell from $SHELL, appends one guarded line, prints the file and line
```

| Shell      | `--install` appends to                                                                                                                                                                                                                       | The line                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| bash       | `~/.bashrc` (a macOS login shell reads `~/.bash_profile`: source `~/.bashrc` from there)                                                                                                                                                     | `if command -v bunavel >/dev/null 2>&1; then eval "$(bunavel completion bash)"; fi`                 |
| zsh        | `$ZDOTDIR/.zshrc`, else `~/.zshrc`                                                                                                                                                                                                           | `if (( $+commands[bunavel] )); then eval "$(bunavel completion zsh)"; fi`                           |
| fish       | `~/.config/fish/config.fish`                                                                                                                                                                                                                 | `if type -q bunavel; bunavel completion fish \| source; end`                                        |
| PowerShell | the profile `pwsh` (or Windows PowerShell) reports as `$PROFILE.CurrentUserCurrentHost`; without one to ask, `~/.config/powershell/Microsoft.PowerShell_profile.ps1` on macOS and Linux, while on Windows it prints the line to add yourself | `if (Get-Command bunavel ...) { bunavel completion powershell \| Out-String \| Invoke-Expression }` |

Running it again changes nothing, and a file with CRLF line endings keeps them. To manage it yourself, save the script instead: `bunavel completion zsh > "${fpath[1]}/_bunavel"`, or `bunavel completion fish > ~/.config/fish/completions/bunavel.fish`. The zsh script loads `compinit` if your `.zshrc` hasn't. The scripts are small: on every Tab they run `bunavel __complete <words>` (the words typed so far, the current one last) and read one candidate per line, `value` or `value<TAB>description` (zsh, fish and PowerShell show the descriptions), then a directive line such as `:4`, cobra's bit flags: 4 means no file names, 16 folders only, 2 no trailing space, 0 file names when there's nothing else. Completion is computed by the installed CLI, so it always matches its version and your config. Completing a project name evaluates the project's config, as every command does: what it prints through `console` or `process.stdout`/`stderr` is dropped, and a config that takes over a second to load (or never finishes) makes that Tab complete nothing, without leaving the shell waiting. Two things get past that: `Bun.write(Bun.stdout, …)` writes straight to the file descriptor, so its text shows up as candidates, and a config that blocks synchronously (a busy loop, `Bun.sleepSync`) holds the Tab until it returns, as the one-second limit is a timer. File names come from the shell's own lists (bash's `compgen`, zsh's `_files`, fish's and PowerShell's path completion) and are escaped, so names with spaces, quotes or `$(...)` are inserted safely, even after a typed `$`; bash escapes them in the script rather than leaving it to readline, whose quoting for several matches can leave `$(...)` live. `__complete` loads only the command being completed (and the config, for project names): about 15 to 23 ms per Tab on an M-series Mac, of which 6 to 8 ms is Bun starting. Bash 3.2 (macOS's) works too, with or without the bash-completion package; it lacks `compopt`, so there a completed folder is followed by a space. In bash, an unquoted file name containing `=` or `:` completes from the text after that character (bash splits words there); quote the name (`--env-file "a=b`) to complete it whole.

**Module registration.** `generate` adds controllers to `controllers`, providers (services, gateways, processors, listeners, tasks) to `providers` and modules to the parent's `imports`, in the closest `*.module.ts` walking up from the new file to the source root. When a folder holds several modules, the one named after the folder wins, then `app.module.ts`; otherwise nothing is guessed. The edit is a token-level text edit, not a reformat: it keeps the list's layout (single line, one per line, trailing comma or not, comments after the last element, `forRoot({...})` calls), adds the import after the last one in the file's quote and semicolon style, and does nothing if the class is already there. Line endings (CRLF), a BOM and a shebang line are kept. It refuses when it can't be sure: the array is a variable, a call, a spread, a getter or a computed key; the options aren't an object literal; the file has no or several `@Module()`; or the class name is already taken in the module (declared there, imported type-only, or imported under that name from somewhere else; an alias such as `import { CatsService as CS }` doesn't count). Then it prints the two lines to add. The result is parsed with `Bun.Transpiler` before it's written. Every write is all or nothing: it first checks that every file it will touch is writable, then writes to temporary files and renames them into place, and on any error undoes the moves and writes already made. Ctrl-C is held until the writes finish. A run killed outright (SIGKILL) leaves a journal in the OS temp folder, and the next `generate` in that workspace undoes the half-applied steps first. It only undoes a step where the file is still exactly what the run wrote. Files edited since, and files written through a symlink that now points elsewhere, are left alone and listed in a warning. A journal older than 10 minutes is reported, not acted on, and one from a folder deleted and recreated at the same path is ignored. A file that appears while the run is writing is never overwritten: the run is undone instead. Symlinked files stay symlinks: the file they point at is updated. Concurrent `generate` runs in one workspace take turns (a lock file in the OS temp folder, keyed on the workspace's real path; a lock whose owner is gone or that is over a minute old is taken over), re-reading the config once they hold it, so none loses another's registration or project. Rewriting a JSON or config file that has comments drops them, and the CLI warns when it does. Guards, interceptors, filters, pipes and middleware aren't registered (they're attached with `@UseGuards()` and friends or `MiddlewareConsumer`), and `generate` prints how.

**Config.** `bunavel.config.ts`, typed with `defineConfig` from `bunavel/cli`, or `bunavel.json`. It's looked up from the current folder upward, stopping at the first folder with a `package.json` (a nested project doesn't pick up its parent's config), unless the config above is a monorepo whose `projects` include the current folder; a subfolder prints which config it uses. Without one, the defaults are a standard app in `src/main.ts`. The config is imported by Bun, with `bunavel/cli` served by the CLI itself (a runtime `Bun.plugin`), so it loads before `bun install`; an async `export default` is awaited. Only real import specifiers are rewritten, never other strings. CommonJS configs (`module.exports`) load too; one that does `require('bunavel/cli')` needs bunavel installed. A config above a project boundary that fails to load is ignored. Errors list every problem with its path (`projects.api.type must be one of 'app', 'library'`, `sourceRot is not a known option (did you mean "sourceRoot"?)`).

```ts
import { defineConfig } from 'bunavel/cli';

export default defineConfig({
  sourceRoot: 'src', // standard mode
  entryFile: 'main', // src/main.ts
  generateOptions: { spec: true, flat: false },
  build: {
    minify: true,
    sourcemap: 'linked',
    external: ['pg-native'],
    define: { DEBUG: 'false' },
    assets: ['public', 'views/**/*.hbs'], // copied next to the output
  },
  start: { envFile: ['.env.local'] },
});
```

**Bundled vs unbundled.** `bunavel start` runs the TypeScript sources as they are, and so do tests. `bunavel build` is for production: unbundled, `import 'bunavel'` reads the framework's ~130 source files, while the bundle is one file. On an M-series Mac with Bun 1.4.5 (median of 15, spawn to listening, including about 7.5 ms of process start):

| Starting the `new` app                | Time    |
| ------------------------------------- | ------- |
| `bun src/main.ts` (unbundled)         | 38.6 ms |
| `bun dist/main.js` (`build`)          | 24.2 ms |
| `build --minify`                      | 22.7 ms |
| `build --compile`                     | 23.6 ms |
| `build --compile --bytecode --minify` | 14.0 ms |

`import 'bunavel'` alone takes 13.7 ms unbundled and 1.4 ms bundled, measured in-process. Decorators and `Symbol.metadata` survive bundling and minification; `test/cli-build.test.ts` checks both.

**Optional peers.** Packages such as `bunavel/mail` (React, React Email), `bunavel/auth/better-auth` (better-auth), `bunavel/health` (`@bunavel/sql`, `@bunavel/redis`...) and `bunavel/inngest` (`inngest/connect`) import their optional peers with `import()` the first time they're needed. `build` bundles a peer that's installed, still behind its `import()`, so a compiled executable carries it without loading it at boot. A peer that isn't installed is left external, so the build succeeds and the app fails only if it reaches that feature, as it would unbundled. This is decided per import (a Bun.build plugin), only for an `import()` inside a bunavel package, not with the global `external` list: a global external would also cut the module out of packages that depend on it, and would hide a missing package in your own code, which still fails the build.

**Assets.** Files the app reads at runtime (static files, templates) aren't part of the bundle. List them in `build.assets` (files, folders or globs, relative to the project root) and `build` copies them into the output folder, keeping their paths (globs skip the output folder and `node_modules`). Resolve them from the output, not the working directory: `join(import.meta.dir, 'public')` in a bundle, `join(dirname(process.execPath), 'public')` in a `--compile` executable, where `import.meta.dir` points into the executable's embedded filesystem.

## Monorepo

`generate app` turns a standard project into a monorepo the first time:

```sh
bunavel g app admin       # src/ and test/ move to apps/shop/, admin goes to apps/admin/
bunavel g library shared  # libs/shared: a workspace package, @app/shared
bun install               # links @app/shared (tsconfig paths resolve it already)
bunavel start             # the default project (shop)
bunavel start admin --port 3001
bunavel build admin       # dist/apps/admin/main.js
bun check -p apps/admin/tsconfig.app.json
```

```ts
export default defineConfig({
  monorepo: true,
  defaultProject: 'shop',
  projects: {
    shop: { type: 'app', root: 'apps/shop', sourceRoot: 'apps/shop/src', entryFile: 'main' },
    admin: { type: 'app', root: 'apps/admin', sourceRoot: 'apps/admin/src', entryFile: 'main' },
    shared: { type: 'library', root: 'libs/shared', sourceRoot: 'libs/shared/src' },
  },
});
```

- **Conversion** moves `src` and `test` together, so the tests' relative imports still work, adds `tsconfig.app.json` to each app (it extends the root one, for `bun check -p`), and points the root `tsconfig.json` at `apps` and `libs`; `paths` into `src/` or `test/` follow them, and scripts that still mention those folders are listed. The config is rewritten in place when the object passed to `defineConfig()` is plain data (checked by parsing it with `Bun.JSON5`); if it computes anything, nothing is moved and the command prints the config to paste. `type: 'application'` is read as `'app'`.
- **Libraries** are real bun workspace packages: `libs/<name>/package.json` is `@app/<name>` with `exports` pointing at the TypeScript source, the root `package.json` gets `workspaces: ['libs/*']` and a `workspace:*` dependency, and the root `tsconfig.json` gets `paths` for `@app/<name>` and `@app/<name>/*`. Bun reads `paths` at runtime and in `Bun.build`, so `import { SharedModule } from '@app/shared'` works in every app with no build step. `--scope @acme` (or `libraryScope` in the config) changes the prefix.
- **Projects.** `start`, `build` and `generate` take a project name (`generate --project`), defaulting to `defaultProject`. Apps read their port from `PORT`, so `--port` runs several side by side.

## Auth

`bunavel/auth` authenticates with a guard that sets `ctx.user`, and authorizes with a Gate and policies, as Laravel does.

```ts
// Type ctx.user and the ability names once, app-wide.
declare module 'bunavel' {
  interface Register {
    user: typeof auth.$Infer.Session.user;
    policies: { post: PostPolicy };          // → 'post.update', 'post.delete', ...
  }
}

@Policy('post')
export class PostPolicy {
  private readonly posts = inject(PostsService);           // policies are providers
  before(user: User) { if (user.role === 'admin') return true; }
  update(user: User, post: Post) { return post.authorId === user.id; }
}

@Module({ imports: [BetterAuthModule.forRoot({ auth })], providers: [PostPolicy], ... })
class AppModule {}

app.useGlobalGuards(AuthGuard);                             // 401 unless @Public()

@Post('/:id')
async update(ctx: Ctx<'/:id'>) {
  const post = await this.posts.find(ctx.params.id);
  if (!post) throw new NotFoundException();
  await this.gate.authorize(ctx, 'post.update', post);      // typed: 403 if denied
}

@Get('/admin')
@Can('dashboard.view')                                      // route-level check
admin() {}
```

- **Better Auth.** `BetterAuthModule.forRoot({ auth })` from `bunavel/auth/better-auth` mounts Better Auth's handler at its `basePath` (default `/api/auth`) and resolves the session into `ctx.user`. `better-auth` is an optional peer dependency, and it runs on `bun:sqlite`.
- **Roles and permissions belong to Better Auth.** bunavel asks Better Auth instead of keeping a second copy of roles:

  ```ts
  // permissions.ts: declared once, exactly as in Better Auth's docs
  export const statement = { ...defaultStatements, project: ['create', 'update', 'delete'] } as const;
  export const ac = createAccessControl(statement);
  export const member = ac.newRole({ project: ['create'], ...memberAc.statements });
  // auth.ts: organization({ ac, roles: { owner, admin, member }, dynamicAccessControl: { enabled: true } }), admin()

  declare module 'bunavel' { interface Register { permissions: typeof statement; session: typeof auth.$Infer.Session.session } }

  @Module({ imports: [BetterAuthModule.forRoot({ auth })] })

  @Patch('/') @HasPermission({ project: ['update'] })        // member role(s) in the active org
  @Post('/:orgId') @HasPermission({ project: ['create'] }, { organizationId: (ctx) => ctx.params.orgId })
  @Get('/users') @HasAdminPermission({ user: ['list'] })     // admin plugin: app-wide user.role
  ```

  | Kind of role      | Declared                                              | Where it lives                                              | Checked by                                   |
  | ----------------- | ----------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------- |
  | Static org roles  | `ac.newRole(...)` in code                             | Your code; a member's role names are stored in the database | `@HasPermission`                             |
  | Dynamic org roles | At runtime: `POST /api/auth/organization/create-role` | `organizationRole` table, per organization                  | `@HasPermission` (same guard, nothing extra) |
  | App-wide roles    | `admin({ ac, roles })`                                | `user.role` (comma-separated for several)                   | `@HasAdminPermission`                        |
  - **Checks always reach Better Auth.** Nothing is cached in bunavel, so a role change, a new dynamic role or a ban applies on the next request. One exception: if you enable Better Auth's `session.cookieCache`, org checks can see a role up to that cache's `maxAge` old. Admin checks always read fresh.
  - **Permission names are type-checked** against your `statement`, which Better Auth itself does not do.
  - **Resource rules stay in policies.** "Owner, or has `project:delete` in this org" lives in a policy that injects `BetterAuthPermissions` and calls `has(user, { project: ['delete'] })`.

- **Plain roles.** `@Roles('admin')` (several mean any of them; stack two to require both) reads the user your auth resolved: Better Auth's admin plugin `user.role`, comma-separated for several, or a `user.roles` array. Pass `AuthModule.forRoot({ roles: (user) => [...] })` for anything else, and register `roles: 'admin' | 'user'` in `Register` to type-check the names. It answers 401 without a user and 403 without the role. On a class and a method, both apply: the method's roles don't replace the class's. Use `@HasPermission` for organization roles, and `@Can` for rules about a specific resource.
- **Any other scheme.** For JWTs, API keys or anything else, pass `AuthModule.forRoot({ authenticate: (ctx) => user | null })`.
- **Mounting other handlers.** `app.mount(path, fetch)` (or a `@Mount()` provider) serves any fetch-style handler under a prefix, such as a Hono app or a webhook relay. `app.mount(path, fetch, { exact: true })` serves only `path` and `path/`, leaving what's under it to the app (a `@Mount()` provider sets `exact = true` for the same). The handler also gets Bun's `server` as its second argument, e.g. for `server.timeout(req, 0)`. When middleware ran on the request, the third argument is the Context that middleware saw (`ctx.user`, `ctx.state`, `ctx.requestId`). A `@Mount()` provider with an `upgrade(req, server)` method handles WebSocket upgrades under its path before middleware runs, as gateways do. It returns undefined once `server.upgrade()` succeeds, or a Response to refuse the upgrade.

### Passwords

`Passwords` hashes with `Bun.password`, which runs on Bun's worker threads and needs no native addon. The default is argon2id; bcrypt is an option.

```ts
@Module({ imports: [PasswordsModule.forRoot()] })            // or forRoot({ algorithm: 'bcrypt', cost: 12 })

private readonly passwords = inject(Passwords);

const hash = await this.passwords.hash(input);               // $argon2id$v=19$m=65536,t=2,p=1$...
const { valid, rehash } = await this.passwords.verifyAndRehash(input, user.passwordHash);
if (rehash) await this.users.update(user.id, { passwordHash: rehash });   // settings changed: upgrade on login
```

- `verify` accepts any argon2 or bcrypt hash (`$2a$`/`$2b$`/`$2y$` too), so hashes imported from other systems keep working. Bun pre-hashes bcrypt input longer than 72 bytes with SHA-512, but PHP and Node's bcrypt cut it at 72 bytes. So when a longer password fails against a bcrypt hash, its first 72 UTF-8 bytes are tried too. `$2x$` hashes come from crypt_blowfish's sign-extension bug and Bun would check them wrongly, so they aren't treated as bcrypt: they go to `fallback`, or throw. A missing hash (`null`, `undefined` or `''`, e.g. an OAuth-only user) returns `false`. `needsRehash(hash)` is synchronous and flags hashes made with another algorithm or cost.
- For hashes from an older scheme, pass `fallback: (password, hash) => boolean`. `needsRehash` flags them, so `verifyAndRehash` upgrades them on the next login. Without a fallback, an unknown format throws instead of reading as a wrong password.
- Bad settings (an unknown `algorithm`, `memoryCost` or `timeCost` outside Bun's range, bcrypt `cost` outside 4–31) throw at boot, not at the first login. Passwords are hashed as given, with no Unicode normalization.
- `hashPassword`, `verifyPassword` and `needsRehash` are also plain functions, for use outside DI.

**With Better Auth.** `bunPassword()` from `bunavel/auth/better-auth` plugs this into Better Auth's `emailAndPassword.password` hook:

```ts
betterAuth({ emailAndPassword: { enabled: true, password: bunPassword() } });
```

New and changed passwords are stored as argon2id. Existing Better Auth scrypt hashes go to Better Auth's own verifier (loaded from `better-auth/crypto` on first use), so current users can still sign in. Each user moves to argon2id the next time their password is set, changed or reset. Better Auth's hook only answers yes or no, so a plain sign-in can't rewrite the hash. Input is NFKC-normalized, the same as Better Auth's default. If the normalized form fails against an argon2 or bcrypt hash, the raw input is tried too, for hashes made without normalization (imported, or from `Passwords`). While users are migrating, response timing is uneven: sign-ins for unknown emails cost an argon2id hash, while legacy users cost a scrypt check. Timing can therefore hint at which accounts are still unmigrated.

### Encryption

`Encryption` (in `bunavel/auth`) encrypts values with AES-256-GCM and rotates keys. It also gives a blind index for looking up encrypted rows. It's synchronous. Under Bun, node:crypto's cipher (BoringSSL) runs inline and is about 10× faster than `crypto.subtle` for small values (`bench/encryption.ts`). `crypto.subtle` is async and goes through a thread pool. So `Encryption` uses node:crypto.

```ts
@Module({ imports: [EncryptionModule.forRoot({
  keys: [{ id: '2025', key: process.env.APP_KEY! }],
  hashKey: deriveKey(process.env.INDEX_SECRET!, { info: 'blind-index' }),   // for hash()
})] })

private readonly encryption = inject(Encryption);

const token = this.encryption.encrypt(user.ssn, { aad: user.id });   // 'v1.2025.<base64url>'
const ssn = this.encryption.decrypt(token, { aad: user.id });
const prefs = this.encryption.decryptJson(row.prefs, { schema: Prefs });   // any Standard Schema
const emailIndex = this.encryption.hash(email.trim().toLowerCase(), { context: 'users.email' });
```

- **Tokens.** A token is `v1.<key id>.<base64url(iv ‖ ciphertext ‖ tag)>`, with a random 12-byte IV and a 16-byte tag. The version and key id are authenticated too, so relabelling a token fails. `aad` (additional authenticated data, such as the row id) isn't stored, but decrypting needs it. That stops a token copied onto another row from opening there. An empty `aad` (`''`) is the same as none. `encrypt()` takes a string (encoded as UTF-8) or bytes. `decrypt()` returns text exactly as it went in (a leading U+FEFF included), `decryptBytes()` returns bytes, and `encryptJson()`/`decryptJson()` handle JSON values. Only canonical base64url is accepted.
- **Rotation.** List every key that may still decrypt. New tokens use `current` (default: the first key), and `decrypt()` picks the key by the id in the token. To rotate, put the new key first, re-encrypt rows where `needsReencrypt(token)` is true with `reencrypt(token, { aad })`, then drop the old key. `reencrypt()` always decrypts first, so a token already under the current key is verified before it comes back unchanged. Ids are letters, digits, `_` and `-`. Without an id, a key is named by a fingerprint (the start of its SHA-256). Keep a key under about 2³² encryptions: IVs are random.
- **Errors.** Every failure throws `EncryptionError`, and its `code` says only what's safe to say. `malformed` means not a token of this format. `unknown_key` means the token's key id isn't configured. `failed` means the tag didn't verify: it was tampered with, encrypted with another key under the same id, or given a different aad. Which byte was wrong is never known. `invalid_content` means the token decrypted but isn't UTF-8, JSON, or what the schema expects. A schema failure gives only the number of issues, never paths, keys or messages. Errors never carry a `cause`, the token, the key or the plaintext.
- **Blind index.** `hash(value, { context })` is HMAC-SHA256 over the context, a NUL byte and the value, as 43 base64url characters. Store it next to the ciphertext and query by it. The context keeps two columns' indexes apart. It needs `hashKey`, a key of its own that is never derived from the encryption keys, so rotating those leaves every stored hash valid; without it `hash()` throws. `deriveKey(secret, { info: 'blind-index' })` makes one. `blindIndex(value, hashKey)` gives the same result outside DI.
- **Keys.** A key is 32 bytes. Pass the bytes, or text holding them as base64, base64url or 64 hex characters. A `hex:` or `base64:` prefix restricts reading to that encoding. Bad keys throw at boot, and the options (raw keys) are never registered as a provider anyone can look up. `generateKey()` (or `generateKey('hex')`) makes one. `keysFromEnv(process.env.APP_KEYS, 'APP_KEYS')` reads `id:key,id:key` pairs, current first. `deriveKey(secret, { info })` derives independent keys from one high-entropy secret with HKDF-SHA256. Its `secret` is raw bytes: a string counts as its UTF-8 and is never decoded from base64 or hex the way a key is. For a passphrase a person typed, use `deriveKeyFromPassphrase(passphrase, salt)`, which uses scrypt, N=2¹⁵. HKDF alone would make a weak passphrase cheap to guess.
- **Outside DI.** `encrypt`, `decrypt`, `decryptBytes`, `encryptJson`, `decryptJson`, `needsReencrypt` and `blindIndex` are plain functions taking a key, `{ id, key }` or a keyring (current first). Keys given as text are checked once and cached. `needsReencrypt` reads only the token's header. `safeEqual(a, b)` compares strings (as UTF-8) or bytes in constant time. A string with a lone surrogate never compares equal; it returns false rather than throwing. Only a value of the wrong type throws.
- **Speed** (Apple M-series, Bun 1.4): 64-byte strings about 670k encrypts/s and 670k decrypts/s, 1 KB about 430k/s, 64 KB about 35k/s, and `hash()` about 3M/s. `forRootAsync({ inject, useFactory })` reads keys from config.

## Routing

Versions, the global prefix and module paths are resolved once, while routes compile: every route still ends up as a path in `Bun.serve({ routes })`, and an app that uses none of them compiles exactly as before.

### Versioning

```ts
app.enableVersioning({ type: 'uri' }); // /v2/users ({ prefix: 'version-' } or { prefix: false } for /2/users)
app.enableVersioning({ type: 'header', header: 'X-API-Version' });
app.enableVersioning({ type: 'media-type', key: 'v=' }); // Accept: application/json;v=2
app.enableVersioning({ type: 'custom', extractor: (req) => ['3', '2'] }); // preferred first

@Controller({ path: 'users', version: '1' }) // or @Version('1') on the class
class UsersController {
  @Get(':id')
  find(ctx: Ctx<':id'>) {} // version 1

  @Get(':id')
  @Version(['2', '3']) // a method's version overrides the class's
  findV2(ctx: Ctx<':id'>) {}

  @Get('health')
  @Version(VERSION_NEUTRAL) // every version
  health() {}
}
```

- **URI versions** become paths of their own (`/v1/users/:id`, `/v2/users/:id`), plain static routes Bun matches natively: no cost per request. `VERSION_NEUTRAL` and unversioned routes have no version segment. A version nobody serves (`/v9/users/1`) is an unmatched path, so it gets the app's 404.
- **Header, media-type and custom versions** share one path. Where a path and method have only unversioned or neutral handlers, the handler goes into the table as is and the request is never read. Where they have versioned handlers, a small dispatcher reads the version once (one `headers.get()`, or one extractor call) and picks the handler from a map. A version no handler claims goes to the path's neutral handler if there is one, else on to the next route Bun would pick (below), and to the app's 404 only when none is left (observed like any unmatched request: access log line, span, metrics). The version is compared as sent, after trimming spaces: `X-API-Version: 1, 2` and `X-API-Version: v1` name no version that exists, so no versioned handler takes them (a neutral route or a mount further on still may; otherwise they get the 404) (use a custom extractor to accept lists or a `v`). A custom extractor may return a list, preferred first: the first version with a handler wins. Numbers it returns are read as text; a throw, or any other value, is answered like an error thrown in a route: through `app.use()` middleware and the global filters, logged and observed (500 when no filter handles it).
- **A version miss goes on to broader routes.** Bun picks the most specific path, so with `/users/me` in version 2, `/users/:id` in version 1 and `/users/*` in version 3, a version-1 request for `/users/me` that misses there is passed on to the route Bun would have picked without it (`/users/:id`, with `id: 'me'`), a version-3 one on again to `/users/*`. Any route can be next: a neutral or unversioned route, a mount, a static prefix. Each route is tried at most once per request, and the 404 comes only when nothing is left. `useHtml()` pages aren't among them: a miss on a versioned route never falls through to a page, so keep versioned param and wildcard routes under a base the client-side router doesn't use. Only misses pay for the lookup (a match over the route table).
- **CORS:** versions of one path and method must share their `@Cors()` settings (a preflight carries no version); different settings fail the boot.
- **`defaultVersion`** is the version of routes that declare none. Under header, media-type and custom versioning it also serves requests that name no version; without it, those requests reach only neutral handlers. Unversioned routes (no `@Version()`, no `defaultVersion`) behave as `VERSION_NEUTRAL`.
- `ctx.route.version` is the version the running handler serves (undefined for neutral ones), for guards, interceptors and logs; `app.routeDefinitions()` carries it too.
- **Errors at boot:** the same method, path and version twice (or two neutral handlers on one path), a `@Version()` while versioning is off, and versions (`defaultVersion` included) that aren't URL-safe text: `'2'`, `'1.1'` and `'beta'` are fine; numbers (write `'2'`), empty lists, `'a/b'`, spaces, `'?'`, `'#'`, `'%'`, `'.'` and `'..'` are refused.
- `@Sse()` routes are versioned like any other route. WebSocket gateways aren't versioned.

### Global prefix

```ts
app.setGlobalPrefix('api', { exclude: ['health', { path: 'webhooks/*', method: 'POST' }] });
// GET /api/v2/users/1, GET /health, POST /webhooks/stripe, GET /api/webhooks/stripe
```

- **Applies to** controller routes (`@Sse()` and upload routes included) and gateways' upgrade paths. It comes before the version segment and the module path: `/api/v2/admin/users`.
- **Excludes** are path patterns (`'health'`, `'users/:id'`, `'webhooks/*'` for the path and everything under it) or `{ path, method }`, matched against the route's path without the prefix and the version segment (with its RouterModule path). An excluded route keeps its version segment. A pattern covers every route it matches as a template: `'users/:id'` also excludes a literal `@Get('users/me')`. The prefix itself must be URL-safe text (`'api'`, `'api/v1'`; no spaces, `'?'`, `'#'`, `'%'`, `'.'` or `'..'` segments).
- **Not prefixed:** `useStaticAssets()` (it has its own `prefix`), `useHtml()` pages, mounts (`app.mount()`, `@Mount()`), and so the health (`/health/live`, `/health/ready`), metrics (`/metrics`) and OpenAPI (`/openapi.json`, `/docs`) endpoints. Those keep the paths they were given, where probes, scrapers and browsers expect them; give them a prefixed path yourself if you want one.
- **Single-page apps:** a wildcard page keeps the JSON 404 under the global prefix (`/api/anything`, unknown versions such as `/api/v9/users` included) and under every URI version a route is served at (`/v1/nothing`), as under its `exclude` prefixes and controller prefixes. Without a global prefix, an unknown version (`/v9/users/1`) can't be told apart from a client-side route, so it gets the page.
- **WebSockets:** `inject(WsServer).of('/live')` and `.of('/api/live')` name the same gateway. A namespace taken before routes compile finds its gateway on first use.
- **Middleware patterns** match with and without the prefix and the URI version segment: `forRoutes('cats')` covers `/api/cats`, `/api/v2/cats` and an unprefixed `/cats` (a mount or an excluded route there). `{ path, version: '2' }` limits a target to one version, under any versioning type (decided at boot). In a module listed in `RouterModule.register()`, the module's own `configure()` patterns also cover its tree path: `forRoutes('admin')` in a module at `'internal'` covers `/api/internal/admin`. The no-match warning names the pattern as written.
- **OpenAPI** lists the paths as served: prefixed and versioned. Under URI versioning each version is its own path, and operationIds get a `_v2` suffix (`_v1_1` for `'1.1'`: only letters, digits and `_`, so SDK generators can use them; `operationIdFactory` receives the version as a fourth argument). Header, media-type and custom versions share a path, which a document can hold once per method: pass `version: '2'` to `createDocument()`/`setup()` to document one version (unversioned and neutral routes stay); without it the first route per path and method is kept, with a warning.

### Route tree

```ts
@Module({
  imports: [
    AdminModule,
    UsersModule,
    RouterModule.register([
      { path: 'admin', module: AdminModule, children: [{ path: 'users', module: UsersModule }] },
    ]),
  ],
})
class AppModule {}
// UsersModule's @Controller('list') @Get(':id') → GET /admin/users/list/:id
```

- Every controller of a module in the tree is served under its path, children under their parent's path joined with their own. A bare module class as a child means `{ path: '', module }`. Modules are still imported where they belong; the tree only says where their routes live.
- `imports: [RouterModule]` without `register()` fails the boot with a message saying so.
- `@Mount()` providers keep their own `path` (a mount names its full path already, and `app.mount()` takes one), and gateways get only the global prefix.
- **Errors at boot:** a module in the tree that the app doesn't import, one module at two paths (across `register()` calls too), a wildcard in a module path, and the duplicate routes a tree creates.

## Middleware

A `MiddlewareConsumer` with Bun-native signatures: middleware get the request `Context` and a `next()` that returns the final `Response`.

```ts
@Injectable()
class RequestId implements Middleware {
  async use(ctx: Context, next: Next) {
    const res = await next(); // already includes error responses from guards and filters
    res.headers.set('x-request-id', crypto.randomUUID());
    return res;
  }
}

@Module({ controllers: [CatsController] })
class AppModule implements ConfiguresMiddleware {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(RequestId, (ctx, next) =>
        ctx.headers.get('x-key') ? next() : new Response(null, { status: 401 }),
      )
      .exclude({ path: '/cats/health', method: 'GET' })
      .forRoutes(CatsController, '/admin/*');
  }
}

app.use(cors); // global: every route, mount and 404
```

- **Targets** are path patterns (`'/cats'`, `'/cats/:id'`, `'/admin/*'` for the path and everything under it, `'*'`), controller or `@Mount()` classes, or `{ path, method, version }` (a `GET` target also covers `HEAD`; see [Routing](#global-prefix) for the global prefix and versions). Patterns describe request paths, as in Express: where a pattern covers a whole route it's decided at boot (zero cost per request); where it covers only some of a route's paths (`'/files/private/*'` on `'/files/:bucket/:key'`, or anything under a mount) it's checked per request. Matching can't be dodged with `..` segments, backslashes or percent-encoded characters (an encoded slash is the exception, below). Other spellings (`'/admin*'`, regex groups) are rejected at boot, and a target that matches no route logs a warning.
- **Order:** `app.use()` middleware, then module middleware (global modules, then the root module, then imported modules by depth; within a module, `configure()` order), then guards, interceptors and the handler.
- **Answer early** by returning a `Response` (or throwing an `HttpException`), or call `next()`. Express-style `next(); return;` also works.
- **404s** run `app.use()` middleware and module middleware whose path targets match the request (`'*'`, or `{ path: '*', method: 'OPTIONS' }` for CORS preflights). On mounts, a body read with `ctx.readBody()` is still there for the mounted handler (reading `ctx.req` directly consumes it).
- **Dynamic modules** configure once per registration, so `Key.forRoot('a')` and `Key.forRoot('b')` each apply their own middleware, with their own providers. WebSocket upgrades run none: use guards on the gateway.
- Path middleware isn't an authorization boundary. As in Express, an encoded slash stays inside one segment for excludes and for decisions made at boot (`forRoutes('/files/private/:name')` doesn't cover `/files/private%2Fsecret` on a `'/files/:key'` route, though Bun hands the handler `key = 'private/secret'`); only includes checked per request also try the decoded path. For authorization, use guards (`@UseGuards`, `@Can`): they attach to the handler itself, not to a path pattern.
- Mounted apps (`@Mount()`, `app.mount()`) have no bunavel handler for a guard to attach to, so path middleware is the only bunavel layer in front of them. Give them their own auth, as you would a mounted Express sub-app.
- **Cost:** middleware is compiled into each route at boot, and synchronous middleware add no promises (about 50 ns each). Apps that only target classes or `'*'` pay nothing else. Once any target is a specific path, routes with a `:param` or wildcard (and mounts) also check per request that the path Bun routed on is the one middleware is matched against (a few hundred ns), and refuse ambiguous ones (leftover `..`, backslashes, a leading `//`) as 404s.

## OpenAPI

`bunavel/openapi` generates an OpenAPI 3.1 document from the compiled routes and the schemas they already validate with, with decorators such as `@ApiTags` and `@ApiResponse` for what the schemas don't say.

```ts
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  OpenApiModule,
} from 'bunavel/openapi';

@Controller('/users')
@ApiTags('Users') // default tag: the controller name minus 'Controller'
class UsersController {
  @Get('/:id', { params: IdParams, query: Fields }) // → path + query parameters
  @ApiOperation({ summary: 'Find a user', description: '...' }) // deprecated, operationId
  @ApiOkResponse({ type: User }) // a Standard Schema; isArray, contentType, headers too
  @ApiNotFoundResponse()
  find(ctx: Ctx<'/:id', { params: typeof IdParams }>) {}
}

OpenApiModule.setup(app, {
  // before listen(): /openapi.json and /docs (Scalar)
  info: { title: 'Cats', version: '1.0.0' },
  securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
  security: [{ bearer: [] }], // for routes behind a guard
  docs: { ui: 'swagger-ui' }, // or false; CDN majors pinned, scriptUrl overrides
});
await Bun.write('openapi.json', JSON.stringify(OpenApiModule.createDocument(app, { info })));
```

- **Schemas to JSON Schema** through [Standard JSON Schema](https://standardschema.dev/json-schema) (`~standard.jsonSchema`, target `draft-2020-12`, OpenAPI 3.1's dialect): zod 4.2+ works without configuration, as should other implementers (ArkType 2.1.28+, Valibot's `toStandardJsonSchema()`), and nothing depends on zod. For other libraries pass `schemaConverter: (schema, { io }) => jsonSchema | undefined`. Requests use a schema's input type and responses its output type. Named schemas (zod's `.meta({ id })`) and recursive ones become `components.schemas` refs; when the output shape differs from the input (zod closes objects and requires defaulted fields) it is named `UserOutput`. A schema that can't be converted (a transform's output, `z.date()`) is documented as any value with a warning; `libraryOptions` is passed through (`{ unrepresentable: 'any' }` for zod).
- **Paths and parameters.** `:id` becomes `{id}`; a final `*` or `*name` becomes a path parameter (`{wildcard}` / `{name}`) described as the rest of the path. Templates OpenAPI considers equal (`GET /p/:id`, `POST /p/:pid`) share one path with the first route's names. `params`, `query` and `headers` object schemas are listed property by property (`Authorization`, `Accept` and `Content-Type` are left to security and content types, as the spec says; header names match case-insensitively). `@ApiParam`, `@ApiQuery`, `@ApiHeader` and `@ApiBody` describe or add what a schema doesn't (a multipart upload, an unvalidated header).
- **Operations.** operationIds default to `Controller_method`, plus `_v2` on versioned routes (`operationIdFactory` to change it; duplicates get `_2`). Paths carry the global prefix and URI versions; `version: '2'` documents one version of header, media-type or custom versioning (see [Routing](#global-prefix)). `@ApiExcludeEndpoint()` and `@ApiExcludeController()` hide routes. A route with no success response declared gets a plain `200`; routes that validate get a `400` with the validation issues shape, routes behind guards a `403`, and routes with a security requirement a `401` (`errorResponses: false` turns these off).
- **Security.** The `security` option applies to routes with any guard (global, controller or route) unless they're `@Public()` (which also drops controller-level requirements and the automatic 401/403); open routes stay open, so there is no document-level requirement. `@ApiBearerAuth()`, `@ApiCookieAuth()` and `@ApiSecurity(name, scopes)` declare a route's requirements explicitly (several are alternatives); `@ApiBearerAuth()` defines its `http` bearer scheme if you didn't.
- **Not documented:** mounts, static files and WebSocket gateways, whose requests bunavel doesn't see the shape of. Add them by hand with `paths: { ... }` (merged over the generated ones), along with `components`, `servers` and `tags`. The served document and docs page are exact mounts (the path and `path/`; anything under them is still the app's): they never appear in it, `app.use()` middleware (CORS) runs on them, and guards don't. Behind a proxy that adds a prefix, set `docs.specUrl`.
- The document is built on the first request and cached; `transform(doc)` can edit it first. `app.routeDefinitions()` (from `bunavel`) gives the same compiled-route details (schemas, guards, metadata, kind) to other tools.

## File uploads

Uploaded files are declared as route options. Multipart bodies are parsed by Bun's native `formData()`, and files arrive as Bun `File`s.

```ts
const AvatarFiles = { avatar: UploadedFile({ maxSize: '2mb', types: ['image/*'], extensions: ['.png', '.jpg'] }) };
const GalleryFiles = { photos: UploadedFiles({ maxCount: 10, maxSize: '5mb' }), cover: UploadedFile({ optional: true }) };
const Profile = z.object({ name: z.string(), tags: z.array(z.string()).optional() });

@Post('/avatar', { files: AvatarFiles, body: Profile })
async avatar(ctx: Ctx<'/avatar', { files: typeof AvatarFiles; body: typeof Profile }>) {
  const file = ctx.files.avatar;                        // File (File | undefined if optional, File[] for UploadedFiles)
  const key = `avatars/${randomFilename(file)}`;        // UUIDv7 + extension; never the client's name
  await this.storage.write(key, file, { type: file.type }); // S3 / R2 / MinIO via bunavel/storage
  await Bun.write(`./uploads/${randomFilename(file)}`, file); // or the local disk
  return { key, name: ctx.body.name };
}
```

- **Errors.** Too large (a file over `maxSize`, more than `maxCount` files, a body over the limit) answers **413**. A missing required file, two files where one is expected, a file under an undeclared field, text in a file field, or a wrong type or extension answers **400**, listing every issue as `{ in: 'files', path, message }`. A non-multipart body answers **415**, a malformed one 400. A browser's empty file input counts as no file.
- **Text fields** become `ctx.body` (a repeated field becomes an array), validated by the route's `body` schema when there is one. A field sent once is a string, so when validation fails on it the field is retried as a one-item array: `tags=a` satisfies `z.array(z.string())`. This works with any Standard Schema library and costs nothing when the first validation passes.
- **Types.** Bun sets `File.type` from the file name's extension and ignores the part's `Content-Type` header (as of Bun 1.4.5), so `types` is a friendlier way to filter by name (`'*/*'` accepts anything, even no type). Neither it nor `extensions` proves what the bytes are: check the content (magic bytes, an image decoder) when it matters.
- **Body limits.** Bun's `formData()` buffers the whole body, so limits are enforced before parsing. `app.listen({ maxRequestBodySize })` sets Bun's server-wide cap (default 128 MB; Bun answers 413 itself). `maxBodySize: '10mb'` on a route lowers it for that route, for any body (JSON too): a larger `Content-Length` is refused before reading, and a chunked body is counted as it's read. When every file rule sets `maxSize` (and `maxCount` for `UploadedFiles`), a route gets a limit by default: those files' total, 512 bytes of part headers per file, and 1 MiB for fields. The `Content-Length` check runs before guards and the handler, so it also covers a handler reading `ctx.req` directly; a chunked body read that way is only capped by Bun's server-wide limit, so read it with `ctx.readBody()` or `ctx.formData()`.
- **Without `files`**, `ctx.formData()` returns Bun's parsed `FormData` and `ctx.readBody()` an object (files included); they share one parse, and both work in middleware in front of a mount. `ctx.bodyCached` is true once either has read the body; `ctx.req.bodyUsed && !ctx.bodyCached` means code read `ctx.req` directly and the body is gone.

## Server-Sent Events

`@Sse()` streams Server-Sent Events from async generators:

```ts
@Sse('/prices', { keepAlive: 15_000, retry: 3000 })
async *prices(ctx: Ctx<'/prices'>) {
  let id = Number(ctx.headers.get('last-event-id') ?? 0);
  while (!ctx.signal.aborted) {
    yield { data: await this.feed.next(ctx.signal), event: 'price', id: ++id };
  }
}
```

- **Values.** A string becomes `data:` lines (one per line), an object with a `data` key, or made only of message fields (`event` or its alias `type`, `id`, `retry`, `comment`, so `{ retry: 1000 }` and `{ event: 'done' }` work), is a message, and anything else is sent as JSON data. A domain object that happens to use only those keys (`{ id: 7, type: 'click' }`) would be framed as a message with no data, so wrap it: `{ data: obj }`. Event names and ids with line breaks are refused, so data can't forge fields.
- **The connection.** The route turns off Bun's idle timeout for the request (`server.timeout(req, 0)`), sends a comment straight away (Bun sends headers with the first bytes), and sends `: keep-alive` comments after `keepAlive` ms of silence (default 15000, `false` disables). Headers: `text/event-stream`, `Cache-Control: no-cache`, `X-Accel-Buffering: no`; `ctx.status()` and `ctx.header()` apply.
- **Disconnects** stop the generator: Bun calls its `return()`, so `finally` runs. A generator parked in an `await` only stops when that settles, so pass `ctx.signal` (the request's `AbortSignal`) to long waits.
- **Pipeline.** Guards, validation, middleware and filters run before the stream starts, so a rejected request gets a normal JSON error. Interceptors receive the iterable (the start of the stream, not each event) and may wrap it; see Cancellation. An error mid-stream (an `HttpException` too) ends the stream (an `EventSource` reconnects) and goes to `app.onUnhandledError`. `HEAD` answers with the headers only: the handler doesn't run (with `sse()` on a plain route, the source is closed unread).
- **Elsewhere.** `return sse(ctx, iterable, options)` streams from any route; `formatSse(message)` frames one message (for example to publish preformatted events).

## WebSockets

`bunavel/ws` serves WebSocket gateways on the app's own `Bun.serve`, with Bun's native pub/sub for rooms. A gateway is a provider: list it in a module's `providers`.

```ts
import { SubscribeMessage, WebSocketGateway, WsException, type WsCtx } from 'bunavel/ws';

const Join = z.object({ room: z.string().min(1) });

@WebSocketGateway('/chat', { heartbeat: { interval: 25_000, timeout: 10_000 } })
@UseGuards(AuthGuard) // the upgrade (an HTTP 401 refuses it); see classGuards for messages
class ChatGateway implements OnGatewayConnection {
  handleConnection(client: WsClient) {
    client.send('welcome', { user: client.user });
  }

  @SubscribeMessage('join', Join)
  join(ctx: WsCtx<typeof Join>) {
    if (rooms.isFull(ctx.data.room))
      throw new WsException({ message: 'Room is full', code: 'ROOM_FULL' });
    ctx.client.join(ctx.data.room);
    return { joined: ctx.data.room }; // the reply, with the message's id
  }

  @SubscribeMessage('history')
  async *history(ctx: WsCtx) {
    for await (const line of this.log.read(ctx.signal)) yield line; // streamed, then an end marker
  }
}
```

**Wire format.** JSON text frames.

| Direction      | Shape                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------- |
| Client message | `{ "event": string, "data"?: any, "id"?: string \| number }`                                        |
| Reply          | `{ "event": <same>, "data": <returned value>, "id"?: <same id> }`                                   |
| Streamed reply | one reply per item, then `{ "event": <same>, "id"?: <same id>, "done": true }`                      |
| Error          | `{ "event": "exception", "data": { "status": "error", "message": string, ... }, "id"?: <same id> }` |
| Server event   | `{ "event": string, "data": any }` (`client.send()`, rooms, `WsServer`)                             |

- **Acknowledgements.** A handler's return value goes back to the sender as a reply. A message with an `id` (a string of up to 128 characters, or a finite number) gets its reply, its stream items, its end marker and its `exception` with that `id`, so a client can match replies to requests. A handler that returns nothing replies `{ event, id }` when the message had an id, and nothing without one. A reply to a message without an id is the plain `{ event, data }`.
- **Streams.** A handler that returns an async iterable (an `async *` method) sends one reply per item, then the end marker. A client reading slower than items come (a send queued, `-1`) is waited for before the next item. An item Bun drops (`0`: the client is over `backpressureLimit`, other sends filled its queue) is sent again once the queue drains; dropped again, the stream ends with an `exception` carrying the id, and no end marker. A closed connection stops the stream: its iterator's `return()` runs, so `finally` blocks do. An error ends it with an `exception` carrying the id, and no end marker; when a filter answers the error with a value, that value is the stream's last item, then the end marker, so a client's stream always ends.
- **Errors.** `throw new WsException('message')` or `new WsException({ message, ...fields })` sends `{ status: 'error', message, ...fields }`. An `HttpException` sends its message, a validation failure `Validation failed` with `issues`, and a guard that refuses `Forbidden resource`. Anything else is logged and answered `Internal server error`, as is an exception whose fields JSON can't encode (a `BigInt`, a cycle). Malformed frames and unknown events get an `exception` too, as does a bad `id` (`"id" must be a string of up to 128 characters or a finite number`); an `id` of `null` is no id. The connection stays open in every case.

**The pipeline.** Each `@SubscribeMessage` handler is compiled once at boot, with its own guards, interceptors, validation and filters, in the order HTTP routes use: guards (class, then method), interceptors (outermost first), validation of `data` against the handler's schema, the handler; then filters on errors (method, class, then global). A handler with none of these is called directly: it costs the same as before the pipeline existed (measured: about 104 ns per message in-process for a handler returning nothing, the same as before, within noise).

- **Contexts.** Enhancers on messages get a `WsContext` (`CanActivate<WsContext>`, `Interceptor<WsContext>`, `ExceptionFilter<E, WsContext>`), the same object the handler gets as `ctx`: `client`, `event`, `data`, `id`, `getClient()`, `getData()`, `getPattern()`, `getId()`, `getType()` (`'ws'`), `route.metadata` (from `@SetMetadata()` on the class and method), `namespace` and `server`. It also reads like an HTTP `Context`: `req` and `headers` are the upgrade request's, `state` and `user` the connection's (what the upgrade's guards set). So a guard written for HTTP routes that reads headers, `user` or metadata works on messages unchanged; one shared with other transports can branch on `ctx.getType()` or use `WsContext.create(ctx)`.
- **Where enhancers run.** Class-level guards run on the upgrade only by default (with an HTTP `Context`, where a guard's refusal is an HTTP error), so guards written for routes, such as `ThrottlerGuard` or an auth guard, work unchanged. `@WebSocketGateway(path, { classGuards: 'messages' })` runs them on every message instead (with a `WsContext`), and `'both'` on the upgrade and every message. Method-level guards always run on their handler's messages. Class-level filters run on the upgrade and on every message; method-level interceptors and filters, and class-level interceptors, run on messages only. A method-level enhancer on a method that isn't a `@SubscribeMessage` handler (`handleConnection`...) fails at startup, since it would never run. The app's global guards always run on the upgrade, so a global auth guard can't be bypassed over WebSocket; with `inheritAppConfig: true` the global interceptors and filters run on every message too, and the global guards follow `classGuards`.
- **Rate limits.** `ThrottlerGuard` works on messages too (method-level, or with `classGuards: 'messages' | 'both'`): it counts per gateway and event against the connection's IP (or the upgrade request's forwarded header with `trustProxy`), refuses with an `exception` (`Too Many Requests`), and sets no headers.
- **Filters.** What a filter returns is sent as the message's reply (with its id); what it throws becomes an `exception`. A filter that returns an HTTP `Response` on a message (one written for routes, applied at class level) is reported and the message answered `Internal server error`. To send something else, call `ctx.client.send()` in the filter and return nothing.
- **Scopes.** Messages share their connection's scope: a request-scoped guard, interceptor or filter on a message gets the instances the upgrade built (`REQUEST` is the upgrade request), and they live until the socket closes.

**Cancellation.** Every message runs as its own call (see [Cancellation](#cancellation)): `ctx.signal` aborts when the connection closes (shutdown included), when an interceptor's `next({ signal })` signal aborts (for the code that `next()` runs: a retrying `next()` starts afresh), or when a resilience `@Timeout` on the handler gives up (for the handler's invocation), and services reach it through `callSignal()`. A value that arrives after the connection closed is dropped. As on routes, the checkpoints between a message's stages (guards, validation, interceptors, the handler) ignore the connection closing unless `@CancelOnDisconnect()` is set, so a message sent just before the client went away is still handled. The connection's scope stays open past its close until its messages' work settles (work an abort left running, and scoped messages still running when it closed), capped by `shutdownTimeout` as request scopes are, and `app.close()` waits for it. An abort by an interceptor's signal answers `{ status: 'error', message: 'The call was aborted' }`, without a log line. `@CancelOnDisconnect()` (or `app.cancelOnDisconnect()`) makes the outermost interceptor's `next()` reject as soon as the socket closes.

**Rooms and namespaces.** `client.join(room)`, `client.leave(room)` and `client.isIn(room)` use Bun's topics, so fan-out happens natively in Bun. Rooms belong to their gateway: gateways on different paths are separate namespaces, and `lobby` on `/chat` is not `lobby` on `/game`.

```ts
class Notifier {
  private readonly ws = inject(WsServer);

  announce(room: string, text: string) {
    this.ws.to(room).emit('announcement', { text }); // the room on every gateway
    this.ws.of('/chat').to(room).emit('announcement', { text }); // only /chat's room
    this.ws.of('/chat').emit('notice', { text }); // every client of /chat
  }
}
```

- `client.broadcast(room, event, data)` sends to the room except the sender. `ctx.namespace` is the handler's own gateway. `to(room, event, data)` is the same as `to(room).emit(event, data)`; `WsServer.emit()` reaches every client of every gateway.
- `subscriberCount(room)` (on `WsServer` or a namespace) and `namespace.size` count this instance's clients.
- `of(path)` takes the gateway's path as written in `@WebSocketGateway` (`'chat'` and `'/chat/'` name `/chat` too). Once the app listens, a path no gateway serves throws.

**Several instances.** With more than one instance of the app, a WebSocket adapter carries room and namespace broadcasts (`to().emit()`, `emit()`, `client.broadcast()`) to the clients connected to the other instances. `RedisWsAdapter` from `bunavel/redis` does it over Redis pub/sub on Bun's `RedisClient`:

```ts
const app = await Bunavel.create(AppModule); // imports RedisModule.forRoot(process.env.REDIS_URL)
app.useWebSocketAdapter(new RedisWsAdapter(app.get(Redis), { channel: 'myapp:ws' }));
await app.listen();
```

- listen() subscribes the adapter before the server accepts connections, so broadcasts are relayed from the first one, and if the adapter can't open, listen() rejects without binding the port. `useWebSocketAdapter()` after listen() throws. close() unsubscribes it (the Redis client stays the app's). Each frame is published once, with the instance's id, so no instance delivers its own broadcast twice. `client.send()` and replies stay local: a client lives on one instance.
- Redis pub/sub is at-most-once: a broadcast sent while an instance is disconnected from Redis doesn't reach its clients. The status a broadcast returns counts this instance's clients only.
- Any other transport fits the `WsAdapter` interface: `open(deliver)`, `publish(topic, payload, compress)` and `close()`.

**Heartbeat and idle connections.** A peer that vanished (a phone that lost its network) sends no close frame, so its socket can stay open for minutes.

- `heartbeat: { interval, timeout }` (ms) pings every connection each `interval` with Bun's `ws.ping()`, and terminates one that answers with neither a pong nor a message within `timeout` of its oldest unanswered ping (so a `timeout` longer than `interval` works too): `handleDisconnect` runs with code 1006. Browsers and Bun's `WebSocket` answer pings by themselves. There is one timer per gateway, not per connection. Paused clients (`client.pause()`) are skipped, since their pongs aren't read.
- `idleTimeout` (ms) closes a connection that sent no message for that long (pongs don't count) with code 4408 (`IDLE_CLOSE_CODE`) and reason `Idle timeout`, within 1.25 × `idleTimeout`.
- Without either, Bun's own idle timeout still applies: it pings a quiet connection shortly before 120 seconds and closes one that doesn't answer.

**Origins.** Browsers don't apply the same-origin policy to WebSocket handshakes, so with cookie auth another site could open a socket as the signed-in user. The `origin` option decides which pages may connect; the default, `'same-host'`, only allows pages on the same host (see [Serving](#serving) for the policies). Requests without an `Origin` header (non-browser clients) are always allowed.

**Backpressure.** `client.send()`, `client.broadcast()` and broadcasts return Bun's send status: the bytes sent, `-1` when the message was queued because the client reads slower than you send, `0` when it was dropped. After a `-1`, wait for `handleDrain(client)` (`OnGatewayDrain`), or `await client.drained()` (at once when nothing is queued), before sending more; `client.pause()` and `resume()` stop and restart reading a client that sends faster than you handle. `backpressureLimit`, `closeOnBackpressureLimit` and `perMessageDeflate` apply to the whole server (see [Serving](#serving)).

**Testing.** `connectWs()` from `bunavel/testing` opens a typed client: `request()` sends with an id and resolves with the reply (rejecting with a `WsTestError` on an `exception`), `stream()` yields a streamed reply's items, `next(event?)` waits for the next other message, `send()` sends without waiting, and `messages` keeps everything received.

```ts
const ws = await connectWs(new URL('/chat', server.url), {
  headers: { authorization: 'Bearer t' },
});
expect(await ws.request('join', { room: 'a' })).toEqual({ joined: 'a' });
for await (const line of ws.stream('history')) lines.push(line);
expect((await ws.next('said')).data).toEqual({ text: 'hi' });
await ws.close();
```

## Rate limiting

`bunavel/throttler` rate-limits requests with named limits, a guard, `@Throttle()` and `@SkipThrottle()`.

```ts
@Module({
  imports: [
    ThrottlerModule.forRoot([
      { name: 'short', ttl: seconds(1), limit: 3 },
      { name: 'long', ttl: minutes(1), limit: 100 },
    ]),
  ],
})
class AppModule {}

app.useGlobalGuards(ThrottlerGuard); // or @UseGuards(ThrottlerGuard) per controller

@Post('/login')
@Throttle({ short: { limit: 1 }, long: { limit: (ctx) => (ctx.user ? 50 : 10) } })
login() {}

@Get('/health')
@SkipThrottle() // every limit; @SkipThrottle({ short: true }) for one, @SkipThrottle(false) to undo a class-level skip
health() {}
```

A method's `@SkipThrottle` always wins over its controller's. Within the same level, a named skip wins over an all-skip.

- **Counting.** A fixed window per limit, client and route (`ttl` in ms; `seconds()`, `minutes()`, `hours()` help). Every limit applies. Over a limit, `ThrottlerException` (429, a `TooManyRequestsException`) carries `Retry-After`. Allowed responses carry `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` for the limit closest to running out, and `RateLimit-Policy` lists them all (`3;w=1, 100;w=60`). Turn those off with `headers: false`.
- **Stores.** The default `MemoryThrottlerStorage` is synchronous, so a sync route stays promise-free. It needs no timers. It keeps a FIFO per window length, so expired windows are dropped as new ones start, at amortized O(1) per new window. It holds at most `maxKeys` windows (default 100,000). At capacity, expired windows go first, then the live window that started earliest. The window being counted is never the one dropped. Each process counts separately. For several instances, pass `RedisThrottlerStorage` on `Bun.redis`. It runs INCR and PEXPIRE in one Lua script (EVALSHA), so two instances can't both open a window, and no key is left without a TTL. Each call waits at most `timeout` ms (default 1000). Without that limit, Bun's client would queue commands while it reconnects, and requests would hang for about 30 s. When Redis is down or slow, requests fail quickly with a 500: limits fail closed.

  ```ts
  ThrottlerModule.forRootAsync({
    inject: [Redis],
    useFactory: (redis: Redis) => ({ throttlers: [...], storage: new RedisThrottlerStorage(redis) }),
  })
  ```

- **Limit functions** must return an integer >= 0. Anything else (undefined, NaN) answers 500 rather than letting requests through. 0 blocks every request.
- **Who is counted.** By default, the client IP from `server.requestIP()`. IPv4-mapped addresses (`::ffff:1.2.3.4`, which Bun reports for IPv4 clients) are unmapped, and IPv6 clients are grouped by /64 (`ipv6Subnet`). Proxy headers are ignored unless you set `trustProxy`. `trustProxy: 1` (or the number of proxies you run) takes that entry of `X-Forwarded-For` counted from the right, so entries a client prepends are never used. `trustProxy: { header: 'cf-connecting-ip' }` reads a header your CDN sets. A port on a forwarded value (`1.2.3.4:80`, `[2001:db8::1]:443`) is removed. A value that isn't an IP address falls back to the socket address. IPv6 addresses are keyed in canonical form. Behind a proxy without `trustProxy`, every client shares the proxy's bucket. Requests without an address (Unix sockets, `app.handle()`) share one bucket. To count by something else, pass `getTracker: (ctx) => ctx.user?.id`, which falls back to the IP when it returns undefined, or extend `ThrottlerGuard` and override `getTracker` or `generateKey`.
- **Skipping.** `skipIf: (ctx) => boolean`, either module-wide or on a single limit.
- **WebSocket gateways.** A gateway's class-level `@UseGuards(ThrottlerGuard)`, and a global one, limit the upgrade request. To limit messages, put it on a `@SubscribeMessage` method, or set `classGuards: 'messages'` (or `'both'`) on the gateway (see [WebSockets](#websockets)): each event of each connection is counted against the connection's IP, without headers, and a refusal is an `exception` reply.

## Idempotency keys

`bunavel/idempotency` makes unsafe routes safe to retry with the `Idempotency-Key` header, as the IETF [draft-ietf-httpapi-idempotency-key-header](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/) describes: the first request runs and its response is stored, and a retry with the same key gets that response again instead of running twice.

```ts
@Module({
  imports: [IdempotencyModule.forRoot({ store: redisStore(), ttl: hours(24) })],
})
class AppModule {}

@Post('/payments')
@Idempotent({ required: true }) // or app.useGlobalInterceptors(IdempotencyInterceptor) for every POST and PATCH
async pay(ctx: Ctx<'/payments', { body: typeof Payment }>) {
  return this.payments.charge(ctx.body);
}
```

```http
POST /payments
Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"
```

- **Replays.** The stored status and status text, the selected headers (`content-type`, `location`, `etag`, `cache-control` and a few more, plus `headers: [...]`; never `set-cookie`) and the body come back with `Idempotent-Replayed: true`. Keys are kept for `ttl` (24 hours). A key belongs to one served route (its method and template, the global prefix and URI version included, and its API version): the same key on another route, or another version, is another key.
- **Refusals** answer `application/problem+json`, as the draft suggests. The same key with a different request is a 422. A duplicate that arrives while the first is still running is a 409; `inFlight: { wait: 5000 }` waits for the first to finish and replays it instead. A missing key where `required` is a 400, as is a malformed one (1 to 255 printable ASCII characters, as a quoted structured-field string or bare). `docsUrl` puts your policy page in the problem's `type` and a `Link` header.
- **Fingerprints.** The default is a SHA-256 of the method, the path and query exactly as sent (so `?a=1&b=2` and `?b=2&a=1` differ), the scope, and the body. JSON is hashed in a canonical form (object keys sorted). Forms are hashed field by field in order, every value of a repeated field, and files by name, type and the SHA-256 of their content (so a new multipart boundary doesn't matter). Anything else is hashed as raw bytes. The body is read from a clone of the request, so validation, the handler and code reading `ctx.req` directly still get it. A keyed body is read in full (from that clone) before the handler runs. Past `maxRequestBodySize` (10 MiB), or the route's own `maxBodySize` when smaller, it isn't read further and the request is answered 413 (`application/problem+json`) without running or claiming the key; the rest of the upload is never read, so oversized uploads don't pile up in memory. `fingerprint: false` turns the check off, or pass your own `(ctx) => string`.
- **What is stored.** 2xx and 3xx responses, and 4xx ones (`storeClientErrors: false` skips them), including the response an `HttpException` thrown by the handler becomes. A response the handler encoded itself (a proxied `Content-Encoding: gzip` body) keeps its encoding, and compression leaves it alone on replay. A failed validation, a 5xx, an unhandled error, and the retryable statuses (`retryableStatuses`, default 408, 409, 423, 425 and 429) release the key, so the client can retry with the same key (after fixing the request). Streams, SSE, files (`Bun.file()`), async iterables and bodies over `maxBodySize` (1 MiB) are sent but not stored: their key is released, so a retry runs again.
- **Timeouts, disconnects and retries.** A handler can outlive its response: an interceptor's `next({ signal })` gives up, or the client goes away under `@CancelOnDisconnect()`. Its result then reaches the client through no interceptor or filter, so it is never replayed. Instead the key stays claimed (and renewed) until the handler really ends, so a retry meanwhile gets a 409 rather than running alongside it. If the handler then succeeds (or throws a client error worth keeping), the key is completed as "finished, result unavailable" for its ttl: repeats get a 409 `application/problem+json` (`type` `urn:bunavel:idempotency:result-unavailable`, or `docsUrl#result-unavailable`) with `Idempotent-Replayed: true`, saying the original request completed after its response was abandoned, so the client checks the outcome instead of running the operation twice. If it fails (a 5xx, an unhandled error, a retryable status), the key is released and the client's retry runs again, after the first run ended. A handler still going after `maxHeldWork` (10 s, the app's default `shutdownTimeout`) stops being renewed and its lock expires after `lockTimeout` (the `abandoned` event), whichever interceptor's timeout answered first. Only aborts of the call count: an `AbortError` or `TimeoutError` the handler throws itself (its own fetch timing out) is an ordinary failure. What can't be seen: a timeout the framework doesn't run (a race inside the handler, a wrapping decorator below `@Idempotent()`) looks like a failure, and releases the key while that work may still run; and with only the global interceptor (no `@Idempotent()` on the method), a handler abandoned by an inner timeout is waited for through the framework's held work, then released. Each `next()` an outer interceptor calls (a retry interceptor) claims again, reusing the request's fingerprint (the body is read once), and a success on retry is stored. A release on a failure is awaited (at most 2 s) before the error goes on, so an immediate retry finds the key free.
- **Scopes.** Keys are per user. By default the scope is `ctx.user.id` (or `.sub`, `.userId`), so one user's key never replays another's response; anonymous requests share one scope. `scope: (ctx) => tenantOf(ctx)` changes it, and `@Idempotent({ scope: 'payments' })` adds a namespace for one route. Stores see a SHA-256 of the scope, route and key.
- **Where it runs.** The interceptor claims the key after guards (so `ctx.user` is known) and before validation; IdempotencyModule's middleware stores the final response, after filters. That middleware sits inside `app.use()` middleware, so with `app.useCompression()` the uncompressed body is stored and each replay is compressed for the client asking (or not). Its order against SessionModule's middleware doesn't matter: session cookies go through `ctx.cookies`, never into the stored response.
- **Locks, and their limit.** A claim is locked for `lockTimeout` (60 s) and renewed every third of it while the handler runs, so the key of an instance that crashed frees itself. There is no fencing token: if renewals fail for longer than `lockTimeout` (the store unreachable, the event loop blocked), another request can claim the key and run while the first is still running, and the first's response is then not stored. The `lost` event (the claim was gone at a renewal) and `renew-failed` (the store didn't answer) report it. Pick a `lockTimeout` well above your slowest handler, and keep side effects that must happen once idempotent themselves (a unique constraint, an upsert).
- **Stores.** `memoryStore({ maxKeys, maxBytes })` for one process: pending claims are never evicted, finished responses go least recently used first past `maxKeys` (10,000) or `maxBytes` (64 MiB), and expired keys are swept every minute. `redisStore({ client?, connection?, prefix? })` on Bun's `RedisClient`: a claim is one `SET key pending NX PX lockTimeout`, and storing, releasing and renewing are owner-checked Lua scripts, so expiry runs on the Redis server's clock. `sqlStore({ sql?, connection?, table?, migrate? })` on `Bun.sql` (Postgres, MySQL 8, SQLite): a claim is an insert on the primary key (`on conflict do nothing`, `on duplicate key update` on MySQL), an expired row is taken over with a conditional update, expiry is judged on the database's clock, bodies go in binary columns, and expired rows are pruned every 10 minutes. The table is created at boot unless `NODE_ENV=production` (or `migrate: false`); `idempotencySchemaSql(dialect, { table })` gives the DDL. Every store passes the same contract tests, including 20 parallel claims of one key (exactly one wins).
- **Events.** `claimed`, `replayed`, `conflict`, `mismatch`, `stored`, `released`, `lost`, `renew-failed`, `abandoned` and `store-failed` go to `onEvent` and to the `node:diagnostics_channel` channel `bunavel:idempotency:<type>`, with the key, scope, route and `ctx.requestId`. `store-failed`, `lost`, `renew-failed` and `abandoned` are logged when nobody listens.

Measured in process (`bun bench/idempotency-session.ts`, memory store): a covered route without a key costs 0.5 µs more than without the module, a new key 15 µs (the body is cloned and hashed, the key claimed, the response read and stored), and a replay 5.6 µs.

## Request IDs

```ts
app.use(requestId()); // or requestId({ header: 'x-correlation-id', trustIncoming: false })
```

With `LoggerModule` (see [Logging](#logging)), every request already has an id, on its log lines too, and this middleware reuses it. The id is the incoming `X-Request-Id` when it is valid: 1 to 128 characters from `A-Z a-z 0-9 - _ . : / + = @ ~`, so spaces, quotes and newlines can't get into logs. Otherwise it is a new `Bun.randomUUIDv7()`, which is time-ordered, so ids sort by arrival. It is set on `ctx.requestId` and sent back on every response, including errors and 404s. The default unhandled-error log already includes it. To log it yourself, read it from the context:

```ts
app.use(async (ctx, next) => {
  const start = performance.now();
  const res = await next();
  console.log(
    JSON.stringify({
      id: ctx.requestId,
      method: ctx.req.method,
      status: res.status,
      ms: performance.now() - start,
    }),
  );
  return res;
});
app.onUnhandledError = (error, ctx) => logger.error({ requestId: ctx.requestId, err: error });
```

Register it first, so other middleware and the handler can read the id.

## Compression

```ts
app.useCompression(); // or app.use(compression({ threshold: 2048, encodings: ['br', 'gzip'] }))
```

Responses are compressed with zstd, Brotli or gzip, whichever the client's `Accept-Encoding` ranks highest (q-values first, then the server's order: zstd, br, gzip). Chrome, Edge and Firefox accept zstd; Safari and older browsers get br (browsers only offer br over HTTPS); curl and most HTTP clients get gzip. `encodings` changes the order or what's offered (`'deflate'` is off unless listed).

- **What's compressed.** Bodies of at least `threshold` bytes (default 1024) whose Content-Type passes `filter` (default `compressible()`: text, JSON, JavaScript, XML, SVG, WebAssembly, uncompressed fonts, SSE). Images, video, archives and woff fonts aren't. A response without a Content-Type isn't compressed: a handler returning a bare string gets its `text/plain` from Bun only when it's sent, so set the type (`ctx.header('content-type', ...)`) to compress it.
- **What's left alone.** HEAD requests, 204, 205, 206 and 304, requests with a `Range` header, responses that already have a Content-Encoding, and `Cache-Control: no-transform`. Every compressible response gets `Vary: Accept-Encoding`, compressed or not. A compressed one loses its Content-Length (Bun sets the new one, or sends it chunked) and a strong ETag becomes weak.
- **Levels.** `quality: 'fast'` (default: zstd 3, br 4, gzip 4), `'balanced'` (zstd 6, br 5, gzip 6) or `'small'` (zstd 19, br 11, gzip 9), or explicit levels such as `{ br: 5 }`. Brotli's own default, 11, is around 300 times slower than 4 for a few percent, so it's only used for bodies compressed once (static files).
- **Threads.** Bodies up to `syncLimit` (default 8 KiB) are compressed in one call on the JavaScript thread. Larger ones go to Bun's worker threads (`Bun.zstdCompress`, `zlib.brotliCompress`, `zlib.gzip`), so the thread that serves every request is free sooner.
- **Streams and SSE.** A body is read for as long as its chunks are ready without waiting, up to 256 KiB: a body Bun holds in memory comes out whole and is compressed in one call. Anything else (a `ReadableStream`, an async generator, SSE, a stream that's always ready or never ends) is compressed as it arrives with `node:zlib`'s streaming compressors, pulled at the client's pace, so memory stays bounded. Chunks that arrive back to back are compressed together, and the compressor is flushed whenever the source goes quiet (and after 64 KiB that produced no output), so each SSE event (and keep-alive) reaches the client at once. `CompressionStream` can't be used for this: it holds its output until the stream ends (measured on Bun 1.4.5). `sse: false` leaves event streams uncompressed.
- **Static files.** For `useStaticAssets()` files, a precompressed sibling (`app.js.zst`, `app.js.br`, `app.js.gz`) in an encoding the client accepts is sent as it is, when it's a regular file at least as new as the original. Other files are answered at once at the per-request levels, while a `'small'`-level copy (br 11, zstd 19) is made in the background on Bun's worker threads, one job per file and encoding and two at a time, and kept in memory for later requests (`static: { cacheSize }`, default 32 MiB, least recently used out; files over `maxFileSize`, default 4 MiB, are always streamed through the compressor). A body too big for the cache is remembered and not compressed at those levels again, an evicted one waits a minute before it's redone, `cacheSize: 0` turns the background work off, and a compressor failure is logged once per file version. Conditional requests (304) and ranges work as before. Compression decides per request from `Accept-Encoding`, which a native Bun route can't, so these files are served from JavaScript. `static: false` leaves static files uncompressed, and Bun serves them natively again.
- **Secrets and BREACH.** Over HTTPS, an attacker who can put text into a compressed response (a search term echoed back, a form field) and watch its size can guess a secret in the same response, such as a CSRF token or session data, a byte at a time. Don't compress such responses: leave their type out of `filter`, call `skipCompression(ctx)` in the handler, or send `Cache-Control: no-transform`. JSON APIs authenticated by a header, static files and pages without secrets are safe to compress.

**In process or at the edge?** Bun's zstd, Brotli and gzip are native code, and with the defaults anything over 8 KiB is compressed off the JavaScript thread, so compressing in the app is fine for API responses and for apps that face clients directly. On an Apple M-series laptop, compressing a 10 KB JSON body costs 30 to 80 µs of CPU per request (zstd cheapest, br most), and the 100 KB body shrinks to 4 to 10 KB (`bun bench/compression.ts`):

| Bun 1.4.5        | 10 KB req/s | CPU µs/req | 100 KB req/s | CPU µs/req | 100 KB on the wire |
| ---------------- | ----------: | ---------: | -----------: | ---------: | -----------------: |
| off              |      43,313 |         24 |        9,773 |        111 |          104,387 B |
| on, not accepted |      42,170 |         25 |        9,635 |        112 |          104,387 B |
| gzip             |      25,034 |         81 |        7,997 |        349 |            9,992 B |
| br               |      25,514 |        103 |        8,028 |        480 |            3,523 B |
| zstd             |      30,763 |         56 |        9,099 |        199 |            4,633 B |

Over loopback the uncompressed rows look fast because bandwidth is free there; on a real network a body a tenth of the size usually wins. Put compression in a CDN or reverse proxy instead when one already terminates TLS in front of the app (it compresses there for free, and caches the result), when static assets are large and hot (precompress them at build time either way), or when CPU is the bottleneck.

## CORS

```ts
app.enableCors({ origin: ['https://app.example.com', /\.example\.com$/], credentials: true });

@Cors({ origin: 'https://partner.example.com', maxAge: 600 }) // on a controller or a route
@Delete('/items/:id') remove() {}

@Cors(false) // no CORS headers here
@Get('/internal') internal() {}
```

`app.enableCors(options)` is `app.use(cors(options))`. `cors()` also works as module middleware (`consumer.apply(cors({ origin: true })).forRoutes('/public/*')`). Either way, routes can override its options with `@Cors()`.

- **`origin`.** `'*'` (default): any origin, without credentials. `true`: the request's origin is echoed, so credentials can be allowed. A string, a RegExp or a list of them: those origins (`'*'` can't be in a list). A function `(origin, ctx) => boolean | string` (or a promise of one): true allows the origin, a string is sent instead. `false`: CORS off. `origin: '*'` with `credentials: true` throws at boot (browsers refuse it): list the origins that may send credentials instead.
- **Caches.** A fixed origin (`'*'` or one string) sends the same headers on every response, requests without an Origin header included, exactly as the natively served static files do. Where the allowed origin depends on the request (`true`, lists, patterns, functions), every response gets `Vary: Origin`, again including those without an Origin header, so a cache or CDN never hands one origin's answer to another.
- **Other options.** `credentials`, `methods` (default `GET,HEAD,PUT,PATCH,POST,DELETE`), `allowedHeaders` (default: echo the preflight's `Access-Control-Request-Headers`, with `Vary` on it), `exposedHeaders`, `maxAge` (seconds), `preflightContinue` (pass preflights on to the route, with the headers added), `optionsSuccessStatus` (default 204).
- **Preflights** (`OPTIONS` with `Access-Control-Request-Method`) are answered for every path, including mounts, static files and paths with no route, since `app.use()` middleware also runs on 404s.
- **Order.** `cors()` runs where it's registered: middleware before it (a rate limit, an IP block) also sees preflights, and on requests that reach `cors()` an `origin` function sees what that middleware put on `ctx` (a tenant, but not the user from a guard, which runs later). That includes auth: **an auth middleware registered before `enableCors()` answers preflights 401, so every non-simple cross-origin request fails.** Register `enableCors()` before auth, or let `OPTIONS` requests carrying `Access-Control-Request-Method` through it. Errors and 404s still carry the headers, so the page can read them, in any registration order: a response from a later middleware or the route passes through `cors()`, and one that an earlier `app.use()` middleware answered or failed with (a 403 from `useCsrf()`, a 429) gets the plain CORS headers applied by the app's middleware chain on its way out, with the target route's `@Cors()` (so `@Cors(false)` still sends none). On that path the `origin` function runs after the early middleware, without the state of any middleware that never ran; if it throws, that response goes out without CORS headers and the error is logged once. (Module middleware runs after all `app.use()` middleware, and that last step only covers `app.use()`: a `cors()` applied in a module misses errors thrown by `app.use()` middleware.)
- **`@Cors()`** on a controller or method replaces the fields it names and keeps the middleware's others. The merged settings of the routes a `cors()` always applies to are checked when the routes compile, so a conflict (credentials on a route under an app-wide `'*'`) fails the boot with the route's name rather than every request; a `cors()` scoped to `/public/*` isn't checked against routes it never serves, and a route it covers only on some paths (`'/files/private/*'` on `'/files/:bucket/:key'`) is checked on its first request there. A preflight is matched to the route the browser asks about, the way Bun would route the real request: a `@Cors()` on `DELETE /items/:id` applies to a preflight for `DELETE /items/7`, not to one for `GET /items/me`. That holds when the preflight lands on an `@Options()` handler or a mount too, so an `@Options('/items/:id')` route can't lift a `@Cors(false)` on `DELETE /items/:id`; only a `@Cors()` on the `@Options()` route itself takes precedence there.
- **Static files.** With a fixed origin (`'*'` or one string), the headers are the same on every response, so Bun keeps serving static files natively, with the CORS headers added to the native routes. Any other `origin` setting needs the request's Origin, so the files are served from JavaScript.

## Security headers

```ts
app.useSecurityHeaders(); // or app.use(securityHeaders({ ... }))
app.useSecurityHeaders({
  contentSecurityPolicy: { directives: { scriptSrc: ["'self'", 'https://cdn.example.com'] } },
  strictTransportSecurity: { maxAge: 63072000, preload: true },
  xFrameOptions: 'DENY',
  crossOriginEmbedderPolicy: 'require-corp',
  xDnsPrefetchControl: false, // any header can be turned off
});
```

The defaults:

| Header                              | Default                                                                                                                                                                                                                                                                 |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Content-Security-Policy`           | `default-src 'self'; base-uri 'self'; font-src 'self' https: data:; form-action 'self'; frame-ancestors 'self'; img-src 'self' data:; object-src 'none'; script-src 'self'; script-src-attr 'none'; style-src 'self' https: 'unsafe-inline'; upgrade-insecure-requests` |
| `Strict-Transport-Security`         | `max-age=31536000; includeSubDomains`                                                                                                                                                                                                                                   |
| `X-Content-Type-Options`            | `nosniff`                                                                                                                                                                                                                                                               |
| `X-Frame-Options`                   | `SAMEORIGIN` (CSP's `frame-ancestors` follows it: `'none'` with `DENY`)                                                                                                                                                                                                 |
| `Referrer-Policy`                   | `no-referrer`                                                                                                                                                                                                                                                           |
| `Cross-Origin-Opener-Policy`        | `same-origin`                                                                                                                                                                                                                                                           |
| `Cross-Origin-Resource-Policy`      | `same-origin`                                                                                                                                                                                                                                                           |
| `Cross-Origin-Embedder-Policy`      | off (`require-corp` breaks cross-origin images and scripts that don't opt in)                                                                                                                                                                                           |
| `Origin-Agent-Cluster`              | `?1`                                                                                                                                                                                                                                                                    |
| `X-DNS-Prefetch-Control`            | `off`                                                                                                                                                                                                                                                                   |
| `X-Download-Options`                | `noopen`                                                                                                                                                                                                                                                                |
| `X-Permitted-Cross-Domain-Policies` | `none`                                                                                                                                                                                                                                                                  |
| `X-XSS-Protection`                  | `0` (turns off the old browsers' filter, which caused leaks)                                                                                                                                                                                                            |
| `X-Powered-By`                      | removed (a mounted app may set it)                                                                                                                                                                                                                                      |

- **CSP.** `directives` (kebab-case or camelCase names) are merged over the defaults: a string or array is a source list, `true` a directive without values, `false` drops a default one. `useDefaults: false` starts from nothing, `reportOnly: true` sends `Content-Security-Policy-Report-Only` to try a policy out. Values with `;`, `,` or control characters are refused at boot.
- **Nonces.** `cspNonce(ctx)` makes the request's nonce on first use (18 random bytes, base64). Put it on inline tags in server-rendered HTML, `` `<script nonce="${cspNonce(ctx)}">` ``, and that response's policy gets `'nonce-…'` in `script-src` and `style-src` (`nonceDirectives` changes which, in either spelling). A directive that isn't set starts from `default-src`. Browsers ignore `'unsafe-inline'` once a directive has a nonce, so inline styles then need the nonce too. Requests that never ask get the fixed policy.
- **Cost.** Everything is worked out once at boot. Per response the middleware only sets the headers the response doesn't already have, so a route can send its own (`ctx.header('content-security-policy', ...)`), and removes X-Powered-By. It runs where it's registered; a response that an earlier `app.use()` middleware answered or failed with (a CSRF 403, a refused request) gets the same headers from the app's middleware chain on its way out, so every registration order works. The exception is a middleware registered before it that replaces the response after `next()` returns (builds a new one instead of passing it on): what it returns is sent as it is.
- **Static files.** Bun's native static routes take headers, so files Bun serves natively carry the same set (the policy without a nonce), still with no JavaScript per request. Pages from `useHtml()` are served by Bun's HTML bundler, which has no place for headers: set those at the proxy, or serve the page from a route.

## CSRF protection

```ts
app.useCsrf(); // unsafe requests must come from the app's own origin
app.useCsrf({ token: true, secret: config.get('CSRF_SECRET') }); // and carry a signed token

@SkipCsrf() // a webhook that checks its own signature
@Post('/webhooks/stripe') stripe() {}
```

**When you need it.** CSRF works by getting a signed-in user's browser to send a request to your app from another site, with the user's cookies attached. If requests are authenticated by cookies (a session cookie, Better Auth's default), protect them. If they're authenticated by an `Authorization: Bearer` header that the page's own script adds, another site can't make the browser send it, so CSRF doesn't apply; leave those routes out, or skip the middleware.

- **The origin check** (always on) looks at what the browser says about where an unsafe request (anything but GET, HEAD and OPTIONS) comes from, as Go's `CrossOriginProtection` does. With `Sec-Fetch-Site` (every current browser), `same-origin` and `none` pass, `same-site` passes only with `allowSameSite: true`, and `cross-site` fails. Without it, an `Origin` header must name the request's own host (`Origin: null` fails). A request with neither header isn't from a browser (curl, another server) and passes: nothing can make it carry the user's cookies. Hosts are compared without the scheme, so it holds behind a proxy that ends TLS. `trustedOrigins: ['https://admin.example.com']` lets those origins through.
- **Tokens** (`token: true`) add a double-submit check on top, for browsers too old to send `Sec-Fetch-Site` and for defence in depth. `csrfToken(ctx)` returns the request's token: the one in its cookie while that still verifies, else a new one from `Bun.CSRF.generate()`, with its cookie set on the response (`csrf`, or `__Host-csrf` when secure; `Path=/`, `SameSite=Lax`, readable by scripts unless `httpOnly: true`). The page sends it back in the `X-CSRF-Token` header (an SPA reads it from the cookie, or from an endpoint returning `csrfToken(ctx)`) or the `_csrf` form field (`csrfField(ctx)` renders the hidden input). An unsafe request then needs that token to equal its cookie and to pass `Bun.CSRF.verify()` (signature, `expiresIn`, default 24 hours). A form field is read with `ctx.formData()`, which caches it, so the handler can still read the body.
- **Compression.** A response that calls `csrfToken(ctx)` or `csrfField(ctx)` is sent uncompressed (`skipCompression(ctx)`): a token next to text an attacker can influence would otherwise leak through the compressed size (BREACH). For an SPA, the token endpoint is a few bytes anyway; for server-rendered forms, only the pages with a form lose compression.
- **The secret** comes from `secret`, else `CSRF_SECRET`. It must be the same on every instance and at least 16 characters. Without one, development uses Bun's random per-process secret (tokens die with the process); production refuses to boot.
- **`sessionId: (ctx) => ...`** binds tokens to a session, as Bun's docs recommend: without it any token the server signed is valid for every user. Return the session id (or user id), or undefined for anonymous requests.
- **Skipping.** Safe methods are never checked. `@SkipCsrf()` on a controller or route (`@SkipCsrf(false)` undoes a controller's on a method), and `exclude: ['/webhooks/*', /^\/public\//]`.
- **Failures** are a `CsrfException`, a 403 whose JSON says why: `{ statusCode: 403, message: 'CSRF check failed: cross-origin request', reason: 'cross-origin' }`. The reasons are `cross-origin`, `same-site`, `null-origin`, `token-missing`, `token-mismatch` and `token-invalid`. The 403 carries the headers of `enableCors()` and `useSecurityHeaders()` whatever order they were registered in (registered after `useCsrf()`, their headers are applied to its 403 on the way out), so an SPA on another origin can read the reason.
- **Static files** are only read with GET, so the middleware leaves them to Bun's native serving.

## Signed cookies

```ts
app.useSignedCookies({ keys: [config.get('COOKIE_KEY'), config.get('COOKIE_KEY_OLD')] });

@Get('/login')
login(ctx: Ctx<'/login'>) {
  signedCookies(ctx).set('sid', session.id, { maxAge: 3600 });
}

@Get('/me')
me(ctx: Ctx<'/me'>) {
  const sid = signedCookies(ctx).get('sid'); // null when missing or tampered with
}
```

`ctx.cookies` is Bun's `CookieMap`, and Bun turns changes to it into `Set-Cookie` headers (bunavel does the same on 404s, mounts and `app.handle()`). Signed cookies sit on top of it:

- **Signing.** `set()` stores `value.signature`, where the signature is an HMAC (`Bun.CryptoHasher`, SHA-256 by default, `algorithm: 'sha384' | 'sha512'`) of the cookie's name and value, base64url. `get()` returns the value only when a key verifies it, compared in constant time. Since the name is signed too, a value signed for one cookie can't be replayed in another. The value is readable by the client: signing stops tampering, not reading.
- **Key rotation.** `keys` are newest first: the first signs, all verify. Put a new key first, keep the old one until the cookies it signed have expired, then drop it. `new SignedCookies(options).read(ctx, name)` also says whether an older key signed the cookie (`stale: true`), so you can set it again. Keys must be at least 32 characters.
- **Secure defaults.** `set()` and `delete()` use `httpOnly: true`, `sameSite: 'lax'`, `path: '/'`, and `secure` when `NODE_ENV=production`; `defaults` and each call's options override them.
- **Without the middleware.** `const cookies = new SignedCookies({ keys })` works on any context: `cookies.set(ctx, name, value)`, `cookies.get(ctx, name)`, and `sign()`/`unsign()` for raw strings. Pass that instance to `app.useSignedCookies(cookies)` to share it.

## Sessions

`bunavel/session` keeps server-side sessions behind a signed cookie: a random id, regenerate on login, flash messages, rolling, idle and absolute timeouts, typed data, and memory, Redis, SQL or encrypted-cookie stores.

```ts
@Module({
  imports: [
    SessionModule.forRoot({
      secrets: [env.SESSION_SECRET, env.SESSION_SECRET_OLD], // newest first
      store: redisStore(), // or memoryStore(), sqlStore(), cookieStore()
      ttl: hours(12),
      cookie: { sameSite: 'lax', secure: true },
    }),
  ],
})
class AppModule {}

@Post('/login')
async login(ctx: Ctx<'/login', { body: typeof Credentials }>) {
  const user = await this.users.verify(ctx.body);
  await login(ctx, user.id); // regenerate(), then set('userId', user.id)
  await session(ctx).flash('info', 'Welcome back');
}

@Get('/cart')
async cart(ctx: Ctx<'/cart'>) {
  return (await session<{ cart: string[] }>(ctx).get('cart')) ?? [];
}
```

- **The session.** `session(ctx)` returns the request's session; so do `inject(SessionService).current()` in a service and `@Session() accessor session!: Session<T>` on a controller (standard decorators can't decorate parameters, so it decorates an accessor). `get`, `set`, `assign`, `has`, `delete`, `clear` and `all` are async, because the first call loads it. `regenerate()` gives the session a new id and destroys the old one: call it on login and on any privilege change, so an id an attacker planted before login is worthless after it (session fixation). It keeps the data (a cart survives login); `regenerate({ keepData: false })` starts empty. `login(ctx, id)` and `logout(ctx)` do that for you. `destroy()` removes it from the store and clears the cookie (with the same attributes it was set with, so `Partitioned` and `__Host-` cookies really go). `flash(type, message)` queues a message that `flashes(type)` reads once. `touch()` extends an unchanged session. `save()` writes now (before a redirect, say) instead of at the end; after `destroy()` it writes nothing.
- **Cost.** A request that never calls `session(ctx)` costs a WeakMap entry: no cookie parsing, no store hit. A request without a session cookie never hits the store either, even when it reads the session. The store is read at most once per request, on the first data call, and written at most once, when the response goes out, only when something changed (or `rolling`, `touch()` or the idle timeout asks). An unchanged session doesn't re-send its cookie.
- **Concurrent requests.** A touch (rolling, `touch()`, the idle timeout) only extends the expiry and `lastSeen`; it never rewrites the data, so a slow read-only request can't undo a write another request made meanwhile. Saving and touching a session change it only while it still exists: a request that loaded the session before a logout (or a regenerate) elsewhere finished writes nothing, rather than bringing the session back, and leaves the cookie alone (a login meanwhile may have set a new one; a cookie naming nothing is cleared by the next request that loads it). Two requests that both change the same session still race: the last write wins.
- **Ids and cookies.** Ids are 256 random bits from `crypto.getRandomValues` (43 base64url characters), signed with `SignedCookies` (an HMAC-SHA256 of the cookie's name and value). A cookie that doesn't verify, or names a session the store no longer has, starts a new session under a new id: an id is never taken from the client. Stores key sessions by a SHA-256 of the id, so a leaked table holds no usable ids. The cookie is `sid` (`cookie.name`), `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when `NODE_ENV=production`, with `Max-Age` from `ttl` (`maxAge: null` makes a browser-session cookie); `domain` and `partitioned` (CHIPS) are there too. A `__Secure-` name is checked to be `secure`, and a `__Host-` one to be `secure`, without a domain, on `/`.
- **Secret rotation.** `secrets` are newest first: the first signs (and, for the cookie store, encrypts), every one verifies. A cookie signed with an older secret is re-signed the next time its session is read. Each secret is at least 32 characters.
- **Expiry.** `ttl` (24 hours) is how long an unchanged session lives. `rolling: true` re-sends the cookie and extends the session on every response that carries one, read or not (a store read and a touch per such request). `idleTimeout` ends sessions unused for that long; an unchanged session that is read is touched once a tenth of it has passed, and the cookie is re-sent with the extended `Max-Age`. `absoluteTimeout` ends sessions that old, however active; `regenerate()` restarts it. `saveUninitialized: true` gives every visitor without a session cookie a new, empty session (and its cookie), whether the route reads it or not, without a store read: that is a store entry for every cookieless request (bots, health checks, crawlers), so leave it off unless you need it.
- **Typed data.** Augment `SessionData` to type every session (`declare module 'bunavel/session' { interface SessionData { userId: string } }`), or pass the type: `session<{ cart: string[] }>(ctx)`. With `schema` (any Standard Schema), data is checked on save (a failure throws, so a 500) and on load (data that no longer fits starts a fresh session). The schema's output is what is kept, so transforms and defaults run on every save and load: keep them idempotent (parsing their own output gives the same output).
- **Stores.** `memoryStore({ max })`: this process only, least recently used out past `max` (10,000). `redisStore({ client?, connection?, prefix? })`: Bun's `RedisClient` (RedisModule's connection, else `REDIS_URL`), a hash per session (the record, and `lastSeen` apart), one `HMGET` to load, Lua scripts to save and touch, expiry on the Redis server's clock. `sqlStore({ sql?, connection?, table?, migrate? })`: Postgres, MySQL 8 or SQLite on `Bun.sql` (SqlModule's connection by default), one select to load, an insert for a new session and an update while the row exists to save or touch, expiry judged on the database's clock, expired rows pruned every 10 minutes. The table is created at boot unless `NODE_ENV=production` (or `migrate: false`), and `sessionSchemaSql('postgres' | 'mysql' | 'sqlite', { table })` gives the DDL for your migrations. `cookieStore({ maxSize })` keeps the whole session in the cookie, encrypted with AES-256-GCM through Web Crypto (a key per secret, derived with HKDF; the id is the additional data, so a ciphertext can't move to another id). There is no store at all, but every request carries the session, saving one over `maxSize` (4,000 bytes) throws, `destroy()` can only ask the browser to drop the cookie (a copy taken earlier stays valid until it expires), and expiry is checked from the record, not the cookie.
- **Auth.** `AuthModule.forRoot({ authenticate: sessionAuthenticator({ load: (id) => users.find(id) }) })` sets `ctx.user` from the id `login()` stored (`key`, default `'userId'`); a request without a session cookie never touches the store. The session middleware runs before guards, so `AuthGuard` sees it.
- **CSRF.** Bind CSRF tokens to the session, so one session's token is useless to another and login (a new id) rotates them: `app.useCsrf({ token: { sessionId: app.get(SessionManager).csrfSessionId } })`. An id this instance destroyed (logout, regenerate) no longer counts as a session, so tokens bound to it die with it; on other instances that holds once the request loads its session.
- **WebSockets.** `@UseGuards(SessionUpgradeGuard)` on a gateway reads the session on the upgrade request; `upgradeSession<T>(client)` returns it in `handleConnection` and message handlers. It is a read-only snapshot for the life of the connection: it doesn't follow later changes, a logout included (close a user's sockets on logout, or re-read with `SessionManager.read(client.request)` before sensitive actions). Extend the guard with `origins` to accept only those browser origins (the gateway's `origin` option already refuses cross-site upgrades by default), or `required = true` to refuse upgrades without a session. `inject(SessionManager).read(request)` reads the session of any raw `Request`.

Measured in process (`bun bench/idempotency-session.ts`, memory store): a request that doesn't read the session costs 0.6 µs more than the same route without SessionModule (0.4 µs with a session cookie it doesn't read), reading without a cookie 1.6 µs, reading a session 3.9 µs, and changing it 5.1 µs.

## Error mapping

Known errors that aren't `HttpException`s get proper responses instead of 500s. Mappers run before exception filters pick a handler, so a filter that formats `HttpException`s also formats mapped errors. A filter whose `@Catch()` names the original error type still receives the original. Catch-all filters (`@Catch()` with no types) now receive the mapped `HttpException`; the original error is its `cause`. Mappers must return an `HttpException`. Anything else they return is ignored. Modules can add mappers too: a provider calls `inject(ErrorMappers).add(mapper)` in its constructor (`ResilienceModule` does), and those run after the app's own and before the built-in ones. An error thrown inside an SSE stream after it has started can't change the response; it is logged as unhandled and ends the stream.

```ts
app.mapErrors(
  validationErrors(), // opt-in: zod/valibot parse() errors thrown in handlers → 400 with issues
  (e) => (e instanceof OutOfStock ? new ConflictException('Out of stock') : undefined),
);
```

| Error                                                                   | Response                             |
| ----------------------------------------------------------------------- | ------------------------------------ |
| Unique or primary key                                                   | 409 `Already exists`                 |
| Foreign key: row still referenced (or the database doesn't say which)   | 409 `Conflicts with related records` |
| Foreign key: referenced row missing (Postgres, MySQL)                   | 422 `Related record not found`       |
| Not null / check                                                        | 422                                  |
| Malformed value (`'abc'` as uuid, too long, out of range, STRICT types) | 400 `Invalid value`                  |
| Malformed JSON or form body (`ctx.readBody()` or a body schema)         | 400 `Malformed request body`         |

- **SQL errors are mapped by default** for Bun.sql on Postgres (SQLSTATE in `errno`), MySQL (error number in `errno`) and SQLite (extended `code`), and for `bun:sqlite`. SQLite reports one code for both foreign-key directions, so both get 409. Response bodies hold only the generic message, since database messages name tables, columns and values. Use `sqlErrors({ expose: true })` in development to add them. Change statuses or messages with `sqlErrors({ responses: { foreignKey: { status: 422 } } })`. Passing your own `sqlErrors()` replaces the default, and `app.disableDefaultErrorMappings()` removes it. Mapped errors keep the original as `cause` and don't reach `onUnhandledError`. Instead, `onMappedError(original, mapped, ctx, kind)` runs. By default it warns, with the route and request id, for `notNull`, `check`, `invalidValue` and `missingReference`, since those usually mean missing validation. It stays quiet for `unique`, `foreignKey` and `exclusion`, which are normal races. Pass your own `sqlErrors({ onMappedError })` to log differently. A body already read by middleware (`ctx.req.text()` instead of `ctx.readBody()`) is a server bug, and answers a logged 500, not a 400. `classifySqlError(e)` returns `'unique'`, `'foreignKey'` and so on for use in your own code.
- **Validation** of route schemas needs nothing; it already answers 400. `validationErrors()` covers schemas you call in your own code. It is off by default: a schema that fails on server-side data would otherwise answer 400 and show its issues to the client.

## Cancellation

Each call the framework runs (an HTTP request, a microservice message, a GraphQL resolver) has one `AbortSignal`, `ctx.signal`. Cancellation is cooperative: an abort stops the call at its next checkpoint, and code that never looks at the signal keeps running.

```ts
class Deadline implements Interceptor {
  intercept(ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(5_000) });
  }
}

@Get('/report')
@UseInterceptors(Deadline)
async report(ctx: Ctx<'/report'>) {
  const rows = await this.reports.load(ctx.signal); // drivers that take a signal stop at once
  await this.reports.save(rows); // a @Transactional method: not started once the call aborted
}
```

- **One signal per call.** `ctx.signal` aborts, with the first abort's reason, when the client goes away (Bun's request signal; for gateway messages and GraphQL over WebSocket, the connection closing), when the transport cancels the call (a gRPC cancel or deadline), when a streamed reply is stopped (a cancel, a closed connection, shutdown), when an interceptor's `next({ signal })` signal aborts (for the code that `next()` runs), and when a resilience `@Timeout` on the handler gives up (for the handler's invocation) (its own timeout, not a service's `TimeoutError` passing through; with no `@Fallback` answering instead; under other decorators too, `@Transactional()` or your own, even one that awaits first). `ctx.aborted` and `ctx.throwIfAborted()` check it without building the signal; the signal is only built when read. Services reach the call they run in without taking a context: `callSignal()`, `throwIfCallAborted()` and `currentCall()` (from `bunavel`, carried by AsyncLocalStorage).
- **Interceptors stop what they start** with `next({ signal })`: when `signal` aborts, that `next()` rejects at once with the signal's reason, and the signal the rest of the chain sees (`ctx.signal`, `callSignal()` in the handler and its services) aborts, so the handler stops at its next checkpoint. The signal covers that `next()` only: the interceptor's own code after it (a `catch`, a `finally`) isn't refused, a later `next()` (a retry) starts with a signal that isn't aborted, and a signal already aborted starts nothing. A client going away still aborts the whole call. This API rather than a `ctx.abort()`: the abort is tied to the work the interceptor started, any `AbortSignal` composes with it (`AbortSignal.timeout()`, an upstream's, `AbortSignal.any()`), there is no timer to clear, and it is the same on routes, message handlers and resolvers.
- **What an abort answers.** The reason is thrown, so filters see it. An `HttpException` reason answers itself. A signal's own reason (`AbortSignal.timeout()`'s `TimeoutError`, a plain `abort()`) answers 503 on a route, a `SERVICE_UNAVAILABLE` error on a resolver and `The call was aborted` to a message, without being logged. A client that went away gets 499, which nobody reads; a cancelled gRPC call gets no reply. To answer something else, catch it in the interceptor: `catch (e) { if (e === signal.reason) throw new GatewayTimeoutException(); throw e; }`. A `@Timeout` on the handler keeps its own error (see Resilience).
- **Checkpoints.** The framework checks the call before each guard, before validation, before each interceptor and before the handler; and where it already wraps a call: resilience-decorated methods (and their retries and fallbacks), `@Transactional()` methods and `withTransaction()` (before they start and before they commit), and `CommandBus.execute()` / `QueryBus.execute()`. A route with no guards, interceptors, validation or middleware calls its handler at once, with nothing to check.
- **The guarantee.** After an abort, the handler never performs its next write, if that write goes through a checkpoint or is given `ctx.signal`. A write already in flight completes. Code that ignores the signal keeps running until its next checkpoint: a CPU loop, a driver that takes no `AbortSignal`, and in `await a(); await b();` a `b()` that goes through no checkpoint. Add your own with `ctx.throwIfAborted()` or `throwIfCallAborted()`.
- **Use a transaction for handlers with more than one write.** Two writes with no checkpoint between them can leave the first without the second. In a transaction they stay together: the Drizzle, Prisma, TypeORM and Mongoose hosts refuse to commit once the call was aborted, so it rolls back. Work that must commit whatever happens to the call (a background job a request starts) opts out with `@Transactional({ cancellable: false })`, which runs it outside the call (and the transactions it starts in turn), or runs in `runOutsideCall(fn)`, which leaves the call altogether. Leaving the call doesn't leave a transaction: work that joins a transaction already open still commits or rolls back with it. Work the framework runs in the background runs outside any call, even when a request started it: queue job handlers, scheduled jobs, `EventEmitter.emit()` listeners, CQRS event handlers and sagas (`EventBus.publish()`, awaited or not: their errors never reach the publisher), and a gateway's `handleConnection`. `EventEmitter.emitAsync()` is the exception: the caller waits for its listeners and gets their errors, so they run in the caller's call.
- **Late results.** A handler that finishes after the abort has its value dropped: the call answers once, and nothing set late (a status, a header, a body) reaches a connection.
- **After-steps on abort.** The `next()` the abort concerns rejects at once: the one given the signal, or, under `@CancelOnDisconnect()`, the outermost interceptor's when the client goes away or the transport cancels. Everything inside it finishes in the background: inner interceptors' `finally` blocks still run (logging, metrics), their return values are dropped (no response mapping), and their errors go to `app.onUnhandledError` (a microservice's logger) instead of to anyone waiting, unless they are the abort itself, an error caused by it, or an `HttpException` / `RpcException`. The response (and a microservice message's ack or nack) goes at once, but the call stays open until that work settles, or a `@Timeout` on the handler left it running: its `RequestScope` ends then, and a microservice handler leaves the in-flight count then, so a shutdown drain waits for it. The wait is capped by the app's `shutdownTimeout` (a microservice's `drainTimeout`), after which the scope ends anyway with a warning naming the route or pattern; when that timeout isn't a positive number, the cap is 30 s, so held work always ends. `app.close()` waits for those scopes within `shutdownTimeout` (0 or less: not at all), then ends any still held, before the hooks that close connections. A stream that `next()` resolved with (an `@Sse()` source, a streamed body) isn't cut by its signal: the signal stops applying once `next()` settled. A message handler stopped midway is an internal error (RMQ's `nackOnInternalError` nacks it), and an aborted event is logged as a warning.
- **Client disconnects are opt-in.** By default nothing listens for a disconnect while the chain runs, and the checkpoints between a route's stages (before guards, validation, interceptors and the handler) don't read the client's signal (Bun builds a request's signal the first time it is read, so reading it on every guarded request would cost): a disconnect is seen by the checkpoints services go through (resilient methods, transactions, the buses, `throwIfCallAborted()`), by code that reads `ctx.signal`, and by the stage checkpoints once something read it. The interceptors' after-steps run when the chain finishes. `@CancelOnDisconnect()` on a controller or method (the method wins) makes the outermost interceptor's `next()` reject at once instead, so logging and metrics run straight away, and the route's checkpoints read the client's signal too; `app.cancelOnDisconnect()` sets the default for routes and resolvers, and `cancelOnDisconnect: true` in a microservice's options for its handlers (a gRPC cancel or deadline). It costs one listener on the request's signal per request whose handler is still running.
- **Streams.** On `@Sse()` routes and streamed microservice replies, interceptors see the start of the stream (the handler returning the async iterable or Observable), not each item; to act per item, return a wrapped generator. An abort of the call stops the stream: the generator's `return()` runs its `finally`, and `ctx.signal` is aborted for one parked on a long wait.
- **Order.** Interceptors run in the order they are registered, the first outermost: global, then controller, then method, after the guards. An error from the handler (or from validation) reaches them inner to outer; one an interceptor throws reaches only those outside it; exception filters run after them all.
- **Cost.** A request pays one AsyncLocalStorage entry, and its own `AbortSignal` isn't built unless something reads it (`ctx.signal`, `ctx.aborted`, or a checkpoint under `@CancelOnDisconnect()`). The call's `AbortController` is made only when something reads `ctx.signal` or aborts it, and `next()` listens for an abort only when given a signal (or, under `@CancelOnDisconnect()`, for the outermost interceptor while the rest of the chain is still running).

## Provider scopes

`Scope.DEFAULT`, `Scope.REQUEST` and `Scope.TRANSIENT`. A provider that depends on a request-scoped one becomes request-scoped too (scope bubbling).

```ts
@Injectable({ scope: Scope.REQUEST })
class Tenant implements OnRequestDestroy {
  readonly id = inject(REQUEST).headers.get('x-tenant'); // REQUEST is the route's Context
  onRequestDestroy() {} // runs when this request's response is ready
}

class Billing {
  private readonly tenant = inject(Tenant); // now request-scoped too (bubbling)
}

@Controller('/invoices') // request-scoped as well: built per request, only on its own routes
class InvoicesController {
  private readonly billing = inject(Billing);
}

const db = {
  provide: DB,
  scope: Scope.REQUEST,
  inject: [REQUEST],
  useFactory: (req: Context) => connect(req),
};

@Injectable({ scope: Scope.TRANSIENT }) // a new instance per injecting class
class Logger {}
```

- **Bubbling.** Anything that injects a request-scoped provider (or `REQUEST`) becomes request-scoped: services, factories, aliases, controllers, guards, interceptors, filters, middleware classes and gateways. It is worked out at boot, by noticing which constructors ask for something request-scoped. `app.get(Billing)` then throws `RequestScopeRequiredError`, naming the chain.
- **One instance per request** is shared by every stage of the request: middleware, guards, interceptors, the handler and filters. A request-scoped guard on a singleton controller only builds the guard per request.
- **Transient** providers get a new instance per injecting class. One built at boot (or for a route's guards and interceptors) lives as long as the app and gets lifecycle hooks. One built during a request belongs to that request. One fetched later with `app.get()` belongs to the caller: it isn't tracked and gets no hooks.
- **Lifecycle.** Request instances get no `onModuleInit`/`onModuleDestroy`. Instead, `onRequestDestroy()` runs once the response object is ready, dependents first. It also runs after error responses. It can be async, and a throwing hook is logged without affecting the response.
  - **Warning: streamed bodies.** The hook runs as soon as the handler returns its `Response`, before a `ReadableStream` or SSE body has been sent. Don't close resources a stream still reads in `onRequestDestroy`. Instead, close them when the stream finishes (its `cancel()` or last `pull()`). `@Sse()` routes are the exception: on a request-scoped route, the scope ends when the event stream ends (finished, failed or closed by the client). If the response is replaced or dropped before streaming (middleware returning another `Response`, an error, a client that already left), the scope ends right away. Middleware may re-wrap the same stream (`new Response(res.body, res)`), but a body piped through a transform (compression) counts as a different response. With `app.handle()`, read or cancel an SSE response's body, or its scope never ends.
- **WebSocket gateways** that are request-scoped get one instance per connection (transient ones too), built when the socket opens in the upgrade request's scope, so they share instances with the gateway's guards. `REQUEST` is the upgrade request. The scope ends after `handleDisconnect`. Messages don't get scopes of their own: request-scoped guards, interceptors and filters on messages use the connection's scope, which a connection keeps for them even when the gateway itself is a singleton.
- **Factories** that are request-scoped or transient run per request or per injection, so they must be synchronous. Put async setup in a singleton factory and inject that. Their `inject` tokens are checked at boot. Module classes and `@Mount()` providers are built once and can't be request-scoped: that is an error at boot.
- **Discovered decorators need singletons.** `@Cron`/`@Interval`/`@Timeout` jobs, `@OnEvent` listeners and `@Policy` classes have one long-lived instance. If such a class is request-scoped (declared or bubbled) or transient, boot fails and names the chain; it isn't silently skipped. Explorers can use `moduleRef.nonSingletons()` for the same check.
- **Testing.** `overrideProvider(X).useClass(Fake)` and `.useFactory()` keep `X`'s scope unless `Fake` declares its own; `.useValue()` is a singleton. `app.resolve(Token, new RequestScope(fakeRequest))` builds request-scoped providers outside a request. Pass the same scope to share instances, and call `scope.end()` to run `onRequestDestroy`. After that, the scope can't resolve anything. A testing module's `resolve(Token)` also works without a scope (a new one per call). See [Testing](#testing).
- **Cost.** Scopes are plain objects, not AsyncLocalStorage: constructors are synchronous, so the container knows which request it is building for. Routes that use nothing request-scoped compile exactly as before, and an app without scoped providers pays nothing (measured: same ns/request as before). A scoped route pays for building its instances (about 200–300 ns for a small graph) and stays promise-free if its stages are synchronous.

## Serving

```ts
await app.listen(); // $BUN_PORT, $PORT, $NODE_PORT, else 3000 (Bun's own default)
await app.listen({
  port: 8080,
  idleTimeout: 30,
  maxRequestBodySize: 50 * 1024 * 1024,
});
```

- **`idleTimeout`** (seconds, Bun default 10, max 255, 0 disables) also covers a request whose handler hasn't written anything yet, so a slow report or upstream call is reset after 10 s by default. For a single long-lived request, call `ctx.server.timeout(ctx.req, 0)` in the handler (`@Sse()` routes do this for you).
- **Closing during boot.** `app.close()` waits for an `init()` or `listen()` still running before it shuts down. A bootstrap hook that waits on something outside the app (a broker, a first connection) would make that close hang for as long as the wait lasts, so `inject(SHUTDOWN_SIGNAL)` gives an `AbortSignal` that aborts as soon as `close()` is called (or a hook from `enableShutdownHooks()` fires), before that wait. Race it in the hook and give up; the abort `reason` is the signal name, or `'close'`.
- **`reusePort`** is off by default; pass `reusePort: true` to run one process per core on Linux. (It used to default to on, but on macOS that lets a second server silently bind a port that's already in use.)
- **`hostname`** defaults to all interfaces. On macOS that bind can share its port with another process listening on 127.0.0.1 or [::1], and connections to that loopback address (or to `localhost`) then reach the other process. Local and test servers should pass `hostname: '127.0.0.1'`.
- **Stopping the server.** `app.close()` stops accepting connections, then waits up to `app.shutdownTimeout` (default 10 s) for requests still in flight (streamed responses and static files included) and open WebSockets. Once none are left for about 50 ms (a settle window, so a request already on the wire is still dispatched and served) it closes the remaining connections. That includes a keep-alive connection whose request body the app answered without reading (a 413, a guard's 401, a 404): Bun's graceful stop alone would wait on it until the idle timeout.
- **WebSocket origins.** Browsers don't apply the same-origin policy to WebSocket handshakes, so with cookie auth another site could open a socket as the signed-in user. By default (`'same-host'`) a browser may only connect from a page on the same host: the `Origin` header's host and port must equal the request's `Host` header. The scheme is ignored, so this still works behind a proxy that terminates TLS and keeps `Host`. For a frontend on another domain, list exact origins, `@WebSocketGateway('/ws', { origin: ['https://app.example.com'] })`, or pass a function that returns `true` to allow (for wildcards or app schemes like `capacitor://`). `'same-origin'` also compares the scheme against the request URL, so it only works when the scheme reaches bunavel unchanged: plain HTTP, or `listen({ tls })`. Behind a proxy that terminates TLS it never matches. `'*'` allows any origin. Requests without an `Origin` header (non-browser clients) are always allowed. This default replaced `'*'`: a refused connection logs one warning per gateway naming the Origin and Host. Behind a proxy that rewrites `Host` (nginx's default `proxy_pass` sends the upstream name), or with a frontend on another port such as a Vite dev server, list the allowed origins. App schemes like `capacitor://` need a function.
- **TLS.** `listen({ tls: { key: Bun.file('./key.pem'), cert: Bun.file('./cert.pem') } })` serves HTTPS and `wss://` with Bun's built-in TLS. The options go to `Bun.serve` unchanged: `key`/`cert` are the PEM contents (a string, Buffer or `Bun.file()`, or arrays of those), plus `passphrase`, `ca`, `requestCert` for mTLS, `ciphers` and so on. `tls: null` or `false` means plain HTTP, so `tls: useTls && {...}` works. Pass an array of entries, each with a `serverName`, to serve several certificates by SNI. listen() rejects an entry without both a key and a cert: Bun would otherwise serve plain HTTP (for example when `process.env.TLS_KEY` is unset) or fail every handshake. It also rejects a string that isn't PEM, which is almost always a file path that should be wrapped in `Bun.file()`, and Bun's deprecated `keyFile`/`certFile`/`caFile` (use `key: Bun.file(path)`). A bad config fails before any lifecycle hook runs.
- **WebSocket backpressure.** `client.send()` and `client.broadcast()`, which returned nothing, and `WsServer.to()`, which returned a boolean, now return Bun's send status: the bytes sent, `-1` if the message was queued because a client reads slower than you send, or `0` if it was dropped (the connection is closed, or it already buffers more than `backpressureLimit`). For a room, `-1` means some member is backpressured. `0` means the room is empty, the server isn't listening, or the message was dropped for some member (check `subscriberCount()` for an empty room). A truthy result means every member got the message or has it queued. This is a breaking change for `to()`: it used to return `true` for an empty room and `false` only when not listening, but an empty room now returns `0`, the same as not listening. After a `-1`, implement `handleDrain(client)` (`OnGatewayDrain`, a Bun-specific hook) to send more once the queue is written out. `client.bufferedAmount` shows what's queued. `client.pause()`/`resume()` stop and restart reading a client that sends faster than you can handle. Its idle timeout is suspended while paused, so a peer that disappeared isn't noticed until `resume()`. Gateway options `backpressureLimit` (Bun default 16 MB, `0` means no limit), `closeOnBackpressureLimit` (close with 1006 instead of dropping) and `perMessageDeflate` apply to the whole server in Bun, so gateways that set them must agree, or boot fails (`perMessageDeflate: true` equals `{ compress: 'shared', decompress: 'shared' }`). With deflate on, a message is compressed only when its send passes `true` as the last argument. This includes `WsServer.to()`, which doesn't compress by default, unlike Bun's `server.publish()`.
- **Static files.** `app.useStaticAssets('./public', { prefix: '/static' })` serves a directory for GET and HEAD: Content-Type from the extension, a weak ETag (`W/"<size>-<mtime>"`) and Last-Modified with 304s, range requests, and `index.html` for directories. Non-canonical paths (`..`, `%2F`), dotfiles (`.env`, `.git`) and symlinks leading out of the directory are refused. Middleware runs as on any route (CORS, logging); guards don't. Routes and controllers take precedence. With the default root prefix, files are served for GET requests no route claims, and everything else still gets the app's 404. A root directory can't be combined with a `GET /*` route (a single-page-app fallback) or a root mount, which would shadow every file: give the files a prefix instead. File names must match exactly, including case and Unicode normalization (a name stored decomposed, as some macOS tools write it, must be requested that way). Several root directories may be registered (tried in order); a miss under a prefix falls back to them, not to a shorter prefix. A prefix inside a broader GET wildcard route (`/api/files` under `/api/*`) is an error at boot. Responses carry `Cache-Control: public, max-age=0`, so browsers revalidate and see a deploy at once.
  - **Served by Bun.** By default (`native: true`), `listen()` registers each file under the directory as a native `Bun.serve` route, so Bun answers it with no JavaScript per request, using `sendfile`. It sends the same headers as the JavaScript path: ETag, Last-Modified, Content-Type, Cache-Control, and for `application/octet-stream` the `Content-Disposition: filename="..."` that Bun adds to file responses. Conditional requests behave as Bun implements them, and the JavaScript path matches them exactly: `If-None-Match` (a list or `*`, compared weakly) gives a 304, and when it is present `If-Modified-Since` is ignored. `If-Match` passes only for `*` or a strong match, so with a weak ETag it answers 412; without `If-Match`, `If-Unmodified-Since` answers 412 when the file changed after that date. `If-Range` with the weak ETag serves the whole file. HEAD with a Range header gets the 206 or 416 headers. Up to 1024 files per directory are registered, found breadth first, and 2048 across all directories; at most 1000 directories are read per scan. A boot warning names the directories a limit cut short. Dotfiles, symlinks, names containing `*` or `\`, and octet-stream files whose names aren't plain ASCII are skipped. A directory holding `index.html` also answers at `dir/`. The scan runs at `listen()`, so apps that only use `app.handle()` never pay for it.
  - **Changes on disk.** Bun reads each file's metadata on every request, so a changed body is served at once. The routes themselves follow the directory's watcher. The first change it reports arms a 50 ms timer, and later changes are absorbed until it fires, so a stream of them (a log written every millisecond) can't put the rebuild off. Then the directory is rescanned and the server reloads its routes (`server.reload()`). Rebuilds start at most once per ten times the last one's duration (never sooner than 50 ms apart, and never more than 2 seconds), so a large directory under constant churn doesn't spend its time rescanning; a change during a rebuild gets one more after it. So the routes catch up about 50 ms plus the watcher's latency after a change when the directory is quiet, and within the larger of 50 ms and ten rebuilds' time (at most 2 seconds) under churn. As a backstop for lost events, every 30 seconds the registered files are checked against the disk (size, modification time, and where they resolve), 256 files per event-loop turn, and any difference triggers a rebuild. New files become native, deleted ones are removed, a changed file gets its new ETag, and a file or folder replaced by a symlink drops out of the native routes, so the JavaScript handler checks it. If the directory path itself is re-pointed (an atomic deploy, `ln -sfn release-2 public`) or deleted and recreated, the watch follows the new directory. Until the rebuild, a deleted file falls through to the JavaScript handler, which answers 404, and new files are served by it. A directory is served natively only while its watcher works: if the watch can't start (on Linux, out of inotify watches, common in containers) or breaks later, the directory is served from JavaScript and one warning names it and the reason. The watch is retried at most every 5 seconds, and the directory becomes native again once it starts. For a directory that untrusted parties can write to, use `native: false`: until a rebuild, Bun follows the old route's path, which a swapped-in symlink could redirect.
  - **When it applies.** The decision is made per file, from its URL: a file is served natively when no middleware would run on a GET (or HEAD) for it. So `app.use()` middleware keeps every file in JavaScript (except the built-ins that only add fixed headers to files: `useSecurityHeaders()`, `enableCors()` with a fixed origin, and `useCompression({ static: false })`, whose headers the native routes carry instead), while module middleware aimed at other paths doesn't: a single-page app at the root with auth on `forRoutes('/api/*')` is served natively as it is. A file that middleware covers (`forRoutes('/static/private/*')`, honouring `exclude()`) goes through it, from JavaScript, as before. `{ middleware: false }` opts a directory out of catch-all middleware, from `app.use()` and from modules' `forRoutes('*')` (CORS headers, request ids, logging), so its files can be served natively anyway. Middleware aimed at specific paths still applies: a file it covers is served as without the option, with all its middleware, so the option never drops a guard on part of the files. For a root directory, the other files are tried before the 404's middleware. The check runs at every rebuild, so a file added later under a guarded path gets the middleware too. A file is never registered over a route that would answer its URL first: an exact or `:param` route, a longer wildcard, another directory's prefix, or a HEAD-only route (for HEAD). Root files only get URLs no route matches. Several root directories keep their order: a later one's file goes native only where every earlier one is served natively and holds nothing at that path, and a `{ middleware: false }` root directory is tried before the 404's middleware only if no default root directory comes before it. `app.handle()` always uses the JavaScript handler, which sends the same headers.
  - **The JavaScript handler** serves what isn't native: files added since the last rebuild, symlinks, files past the limits, other spellings of a path (`%40` for `@`, lowercase hex), directories under middleware, and `native: false`. It caches each lookup with the file's size and modification time, misses included. Paths longer than 256 characters aren't cached, and the cache holds at most 10,000 files and 1,000 misses. A cached file costs one `stat()` per request; if the file has changed or gone, the path is looked up again. The directory's recursive `fs.watch()` clears the cache on any change, and entries expire after 2 s in case an event is lost. Each uncached lookup resolves the directory again, so a re-pointed directory restarts the watch. If the watcher can't start, nothing is cached. A path is checked exactly as before the cache: segment by segment against the real names, then `realpath()` against the directory. Embedded files (below) are always served from JavaScript, with their content-hash ETag.
- **Full-stack apps.** Import an HTML file and Bun bundles it, including its `<script>` (TS, TSX, JSX) and `<link>` (CSS) tags. bunavel hands the page to Bun's own HTML routes:

  ```ts
  import index from './client/index.html';
  import admin from './client/admin.html';

  app.useHtml('/', index);
  app.useHtml({ '/admin': admin, '/*': index }); // '/*' (or '/app/*') is a single-page-app fallback
  app.useHtml('/*', index, { exclude: ['/api', '/rpc'] });
  ```

  - **Precedence.** Pages answer GET and HEAD only, so other methods still get the JSON 404. Controllers, mounts, gateways and static prefixes beat a wildcard page, and so do the page's own asset URLs. Under a wildcard page, GETs below an `exclude` prefix (default `['/api']`) or below any controller's prefix (`'/cats/7/edit'` for `@Controller('cats')`) don't get the page: they go to whatever route would have answered without it (a `GET '/:username'` still gets `/api`), and otherwise get the JSON 404. A page `'/app/*'` also answers `/app`. These are boot errors: a page on a path a GET route, mount, static prefix or gateway already serves; a wildcard page over a root `useStaticAssets()` whose files it would hide, meaning `'/*'`, or `'/app/*'` when the directory has an `app/` folder (give the files a prefix); a wildcard page whose base is a controller prefix (`'/cats/*'`); and a wildcard page inside an excluded prefix.
  - **Development.** `listen({ development })` passes through Bun's option. It defaults to on unless `NODE_ENV=production`. In development, pages are re-bundled on every request, with source maps and hot reloading (React Fast Refresh included). Use `{ hmr: false }` to turn reloading off, or `{ console: true }` to echo the browser's console to the terminal. `development: false` bundles each page once, minified, on its first request. Bun plugins (Tailwind and others) go in `bunfig.toml` under `[serve.static]`.
  - **Production.** Bundle the server entry ahead of time with `bun build --target=bun --production --public-path=/ --outdir=dist ./src/main.ts`. The pages' JS and CSS go to `dist/` with content hashes, and the bundle carries a manifest that `Bun.serve` serves them from. Without `--public-path=/`, asset URLs come out relative (`./index-abc.js`), and deep links under a wildcard page break. Bun looks up the emitted files relative to the working directory, so start the server from inside the output directory: `cd dist && bun main.js`. Build with `NODE_ENV` unset or set to `production`, because the build inlines it.
  - **Middleware, guards and filters don't run on pages.** Bun serves the HTML and its assets natively, without calling bunavel, and a handler can't return a bundle. Keep the HTML shell public, and protect the data it fetches from your API routes. `app.use()` middleware still runs on API routes and on the 404s under excluded prefixes.
  - **`app.handle()`.** In-process requests follow the same routing, but Bun bundles only inside `Bun.serve`. So a page answers `501` with an `x-bunavel-html: <route>` header, which still lets a test check that a path reaches it. When the app was built with `bun build`, `handle()` serves the built HTML instead, read from the manifest with its ETag.

- **Shutdown.** `app.close(signal?)` (which `enableShutdownHooks()` calls on SIGTERM and SIGINT) runs: `SHUTDOWN_SIGNAL` aborts, `beforeShutdown` hooks, then `onModuleDestroy` → `beforeApplicationShutdown` → server stop → `onApplicationShutdown`. Those phases run one provider at a time in reverse construction order, so where a provider lands depends on the import graph. The first two steps don't. `SHUTDOWN_SIGNAL` (see **Closing during boot**) aborts synchronously before any hook runs, so it also suits stopping new work at once (failing readiness, aborting long steps). `BeforeShutdown.beforeShutdown(signal?)` hooks all run concurrently and are awaited before the first `onModuleDestroy`, while everything is still open and the server still serves. Use them to hold shutdown back, as `HealthModule`'s `shutdownDelay` does. A throwing hook is logged and doesn't stop the others. `app.beforeShutdownTimeout` (ms, default 30 000, `Infinity` for no limit) bounds the whole phase: once it passes, the overrun is logged and shutdown continues, so a hung hook can't stall `close()`. With `enableShutdownHooks()`, a repeat signal within 1.5 s of the first (the terminal's Ctrl-C plus a forwarded one) waits for the same shutdown. One after that force-quits at once: it prints `forced exit: shutdown still running` and exits with `128 + signal number` (130 for SIGINT), so a second Ctrl-C always gets you out of a hung shutdown.
- **Redis health.** `RedisModule.forRoot({ healthTimeout })` (default 5000 ms) bounds the boot-time connection check and `check()`; without it, Bun's reconnect backoff makes both take about 30 s to fail. `0` or `Infinity` disables it. It also caps how long boot waits for a Redis that is still starting.

## Standalone application context

`Bunavel.createApplicationContext()` boots the app without a server, for scripts, one-off jobs, migrations, CLI commands and workers. You get every provider and every lifecycle hook. It resolves once `onModuleInit` and `onApplicationBootstrap` have run.

```ts
await using ctx = await Bunavel.createApplicationContext(AppModule); // closed at the end of the block
await ctx.get(ReportService).sendDaily();

const repo = ctx.select(UsersModule).get(UsersRepo, { strict: true });
const perJob = ctx.resolve(JobContext); // request-scoped or transient
```

- **Lookups.** `get(Token)` looks the way the root module sees things: its own providers, its imports' exports, then global modules. After that it tries the other modules' providers. If more than one module holds the token there, `get()` throws and asks you to `select()` the one you mean. `{ strict: true }` looks only at the selected module's own providers. `select(Module)` returns that module, with the same `get()`, `resolve()` and `select()`. When a class is imported several times as dynamic modules (`forFeature()`), `select(Feature)` throws. Pass the DynamicModule object from the imports list instead: `const users = Db.forFeature('users')`, then `ctx.select(users)`. A transient comes back new from every `get()`.
- **Scopes.** `get()` refuses request-scoped providers. `resolve(Token)` gives each call a fresh scope, so fresh instances; a singleton comes back as it is, with no scope. `close()` ends the scopes that have `onRequestDestroy` hooks to run, while connections are still open. Only those are kept until then. Pass your own `new RequestScope(request)` to share instances between calls and to set what `inject(REQUEST)` sees, then end it with `scope.end()`. Jobs draining in `beforeApplicationShutdown` can still resolve: scopes made then are ended too. After `close()` has ended its scopes, `resolve()` refuses to make another one. Singletons and a scope you pass still work.
- **Shutdown.** `close(signal?)` runs the same sequence as the HTTP app (see **Shutdown** under **Serving**) and is safe to call twice. `await using` calls it at the end of the block (`Symbol.asyncDispose`). `enableShutdownHooks()` closes on SIGTERM and SIGINT, then exits.
- **Background modules** work as they do in a server, with no HTTP involved. Queue workers, schedules, workflow workers, the outbox relay, the webhook worker, microservice clients, event listeners and Inngest Connect start at boot and keep the process alive. `close()` drains them: active jobs, steps and publishes finish, async listeners are awaited, and clients disconnect. A script that shouldn't start them can turn them off in its module (`relay: { enabled: false }`, `worker: false`...). Inngest's `serve` mode needs an HTTP endpoint, so in a context only its client (sending events) is useful.
- **Options.** `logger` takes a logger (`debug`/`log`/`warn`/`error`), a `forContext()` factory, or `false`. It's used for the framework's own lines (lifecycle hook errors, package warnings) until a `LoggerModule` takes over. If boot fails, the app is shut down without the `beforeShutdown` phase, since it never served anything. Only instances whose `onModuleInit` completed get their shutdown hooks; ones without that hook count as initialized. That teardown gets at most 10 s. Then, by default, the call rejects with the error. With `abortOnError: true` it writes the error (to the given logger, else to stderr, even with `logger: false`) and exits with code 1.

There's no `bunavel run` command: `bun scripts/backfill.ts` runs a script with a context already.

## Lazy-loaded modules

`LazyModuleLoader` loads a module the app didn't import at boot, the first time it's needed, and returns its `ModuleRef`. The module's file, and the libraries it imports, are only read then. That keeps cold starts short for serverless functions and CLI commands that don't need every feature.

```ts
class ReportsCommand {
  private readonly loader = inject(LazyModuleLoader);

  async run() {
    const reports = await this.loader.load(() =>
      import('./reports/reports.module').then((m) => m.ReportsModule),
    );
    return reports.get(ReportsService)!.build();
  }
}

const ref = await ctx.get(LazyModuleLoader).load(() => ReportsModule); // or from the app
```

- **What loads.** The module's providers are built, with those of modules it imports that the app hasn't loaded yet. Then they get `onModuleInit` and `onApplicationBootstrap`, dependencies first. Modules already loaded (global modules, imports shared with the app or with an earlier lazy module) are reused, not built again. Async factories are awaited. Testing overrides apply as at boot.
- **Once.** A second `load()` of the same module returns the same `ModuleRef`, and concurrent loads share one. The cache is keyed by the module class, or by the DynamicModule object: `load(() => Reports.forRoot())` builds a new module on every call, so create the object once (`const reports = Reports.forRoot()`) and load that. A module the app imported at boot comes back as it is.
- **One at a time.** Loads run one after another. Loads a lazy module's hooks start run one after another too, beside the load that started them; any still queued when it ends join the top-level queue. Loads can't deadlock: the loader tracks which load waits for which (a hook that awaits a load, a load queued behind another), and when a wait would close a loop, the queued load on it starts at once. A hook that fires a load and doesn't await it (`void load(...)`, `load(...).catch(log)`) isn't waiting for it. A loop of awaits only (A's hook awaits B, whose hook awaits A) rejects that await, naming it: `circular lazy load B → A → B`. The loader sees a wait only through the promise `load()` returns: a hook that awaits a promise of its own wrapping a load, made outside the hook (a memoized `this.ready ??= (async () => { await loader.load(B) })()`), is invisible to it and can deadlock. Memoize the promise itself (`this.ready ??= loader.load(() => B)`). As a safety net, a load that waits 10 s in a queue behind a running one logs a warning naming both.
- **What a load owns.** Exactly what it tracked first in its own new modules: the providers and module classes it built, and transients built in its async context, not an app singleton it only re-provides (an alias, a `useValue` holding it, a factory returning it). Hooks run on those only, in the order boot uses (providers in module order, imports first, then module classes), and a failure tears down those only. Instances the app builds meanwhile (route guards at listen, a transient someone fetched), and ones a lazy hook builds in an app module (`moduleRef.instantiate()`), aren't touched.
- **Shutdown.** Loaded instances shut down with the app, in reverse order like the rest, so before the boot providers they use. `close()` waits up to 10 s for loads still running, then tears them down with the rest. Queued loads, and `load()` once `close()` has begun, throw.
- **Failures.** A load that fails (a provider that throws, an `onModuleInit` that rejects) leaves nothing of its own behind. What initialized gets `onModuleDestroy`, `beforeApplicationShutdown`, `onApplicationShutdown` and the framework's last phase, then its modules and instances are dropped, and a later `load()` tries again. A module another load uses (one that succeeded or is still running) stays, so a ModuleRef a finished load handed out stays usable (and its instances get the phases the failed load didn't reach, `onApplicationBootstrap` included); a finished load whose module was dropped is forgotten, so loading it again rebuilds it. A loader that returns something other than a module (the import itself, a class without `@Module()`) throws a `TypeError` saying so.
- **Testing.** `overrideProvider(LazyModuleLoader)` and `overrideProvider(DiscoveryService)` replace them like any provider.
- **Providers only.** A lazily loaded module can't declare controllers: routes are compiled into `Bun.serve` when the app starts listening, so `load()` throws, naming the module and its controllers. Import such a module at boot. Explorers also look only at boot, so gateways, message handlers, `@Cron` jobs and `@OnEvent` listeners in a lazy module aren't picked up.

Measured with `bench/lazy-modules.ts`: a sample CLI whose reports feature imports mongoose, typeorm and graphql and has 150 providers, each variant run as 15 fresh processes (medians, Apple M2 Max, Bun 1.4.5):

| Command                        | Ready (eager) | Ready (lazy) | Done (eager) | Done (lazy) |
| ------------------------------ | ------------: | -----------: | -----------: | ----------: |
| `greet` (doesn't need reports) |      195.0 ms |      29.6 ms |     195.1 ms |     29.7 ms |
| `report` (loads reports)       |      192.6 ms |      29.6 ms |     192.7 ms |    192.6 ms |

A command that doesn't need the feature starts 6.6 times faster. One that does takes the same time in all, since the import is the cost and it moves rather than goes away.

## Discovery

`DiscoveryService` finds the app's providers and controllers, and what decorators say about them. Use it in a module that acts on decorated classes or methods: handlers, jobs, listeners. `DiscoveryService.createDecorator<T>()` makes a typed decorator for classes and public methods whose values discovery can query.

```ts
const Command = DiscoveryService.createDecorator<{ name: string }>();

class Greeter {
  @Command({ name: 'hello' })
  hello() {}
}

class Commands {
  private readonly discovery = inject(DiscoveryService);
  readonly table = new Map<string, () => unknown>();

  onModuleInit() {
    for (const { wrapper, methodName, metadata } of this.discovery.getDecoratedMethods(Command)) {
      const instance = wrapper.instance as Record<string | symbol, () => unknown>;
      this.table.set(metadata.name, () => instance[methodName]!());
    }
  }
}

discovery.getProviders({ metadataKey: Command.KEY }); // classes it is on (on the class or a method)
discovery.getControllers({ metadataKey: MY_KEY }); // a key your own decorator writes to ctx.metadata
discovery.getMetadataByDecorator(Command, wrapper, 'hello'); // { name: 'hello' }; no method: the class's value
```

- **What it lists.** `getProviders()` returns every module's providers and `getControllers()` their controllers, in module order (imports first). Each is an `InstanceWrapper`: `token`, `name`, `metatype` (the class discovery reads metadata from: the provider's class, `useClass`, or the constructor of a `useValue` / `useFactory` object), `instance`, `host` (its module), `scope` and `isController`. Aliases (`useExisting`) are left out, and an object registered in several modules comes back once. `include: [UsersModule]` limits the search to those modules. `getProviders({ includeModuleClasses: true, includeEnhancers: true })` adds module class instances and the classes the app built without registering them (guards, interceptors, filters, class pre-request hooks).
- **When to look.** Every provider is built before the first `onModuleInit` runs, so look from a lifecycle hook. `instance` is undefined before then, and always for request-scoped and transient providers, which have no single instance. Their `scope` is `'request'` (with `requestChain` naming what made it so) or `'transient'`, so an explorer can fail boot instead of skipping them.
- **Metadata keys.** `metadataKey` matches a class with metadata under that key: a discoverable decorator's `KEY`, or a key your own decorator sets on `ctx.metadata` (TC39 decorators keep metadata on the class, and subclasses inherit it). A discoverable decorator matches classes it is on, or that have a method it is on. Its method values are inherited too, and it refuses static and private methods, which discovery can't call.
- **Inject it anywhere.** `inject(DiscoveryService)`, a factory's `inject: [DiscoveryService]` or `app.get(DiscoveryService)` work without importing a module, one per app. The schedule module finds its `@Cron`, `@Interval` and `@Timeout` methods through it (on module classes and guards too).

## Single-file executable

`bun build --compile` bundles the app and the Bun runtime into one binary. bunavel needs no extra configuration for this: it has no dynamic imports, and its decorator metadata needs neither `reflect-metadata` nor `emitDecoratorMetadata`.

```sh
bun build ./src/main.ts --compile --minify --sourcemap --bytecode --format=esm --asset ./public --outfile myapp
./myapp
```

- `--format=esm` is needed with `--bytecode` if `main.ts` uses top-level `await` (`await Bunavel.create(...)`). The default CommonJS output rejects top-level `await` when built with bytecode. Plain `--compile` doesn't need it.
- `--asset ./public` embeds the directory, and `app.useStaticAssets(join(import.meta.dir, 'public'))` serves it from inside the binary. Embedded files have no modification time, so they're revalidated by a content-hash ETag, without `Last-Modified`. A relative path such as `'./public'` is read from disk relative to the working directory, as usual.
- The binary loads `.env` and `bunfig.toml` from its working directory at startup (Bun's defaults). `tsconfig.json` and `package.json` are only used at build time.
- `test/compile.test.ts` builds a small app with this command, runs it, and checks routes, validation, a gateway and embedded assets.

### Ahead-of-time compilation (experimental)

`bunavel build --aot` compiles the app to machine code with Bun's ahead-of-time compiler (`bun compile`, `compile: { aot: true }` in `Bun.build`). It implies `--compile`. The compiler is experimental and, for now, only in Bun canary builds (1.4.6-canary.1 or later, `bun upgrade --canary`). A Bun without it would quietly build a JIT executable instead, so the CLI asks the running Bun first and refuses with that message.

```sh
bunavel build --aot                       # dist/<app>, machine code
bunavel build --aot --explain             # and print the compiler's report on the app
bunavel build --aot --trim                # leave out the Bun APIs the app never calls
bunavel build --aot --aot-harden proof-checks
```

| Flag (config field)                                                         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--aot` (`build.aot`)                                                       | Compile ahead of time. `--no-aot` turns a config's `aot` off. Whenever AOT is off (`--no-aot`, a project's `aot: false`, or not set), the config's AOT-only options (`aotHarden`, `aotOrder`, `aotRecordOrder`, `explain`, and `trim` unless it still builds an executable) wait for a run with `--aot`; only those passed as flags are refused. `--no-bytecode` and `--no-trim` turn off the config's `bytecode` and `trim`.                                                                                                                                                              |
| `--aot-harden <list>` (`aotHarden`)                                         | Extra runtime checks against compiler bugs, for apps that handle untrusted input: `proof-checks`, `ignore-told-ranges`, comma-separated. Slower.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--aot-record-order` (`aotRecordOrder`), `--aot-order <files>` (`aotOrder`) | Profile-guided layout: build a recording executable, run it with `BUN_AOT_ORDER_OUT=app.order` the way it starts in production (Linux only), then build with `--aot-order app.order` for a faster cold start.                                                                                                                                                                                                                                                                                                                                                                              |
| `--trim` (`trim`)                                                           | Leave out the Bun and Node.js APIs the app never calls. Needs `--compile` and a Bun with the compiler.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--explain[=text\|json\|guards\|guards-json\|trim\|allocations]`            | Prints the compiler's report on the app: the lines that compile to slow paths, worst first. It comes from the build itself (`compile.aotExplain` in `Bun.build`), so it describes exactly the executable built, its externals and plugins included. `json` and `guards-json` print one JSON object per line, alone on stdout (the progress goes to stderr), so the report can be piped; each object names its app first (`"app"`), so `--all` stays readable. A text report also takes the compiler's `TS100058` notes (a regular expression built at run time), with their file and line. |

It refuses what the compiler can't do, before building: `--aot` with `--no-compile` or a config's `compile: false` (a config's `aot: true` doesn't override either), `--target` for another platform (it builds only for the machine it runs on: `bun`, or this machine's `bun-<os>-<arch>` with any `-baseline` / `-modern` variant and, on Linux, the libc it runs, `-musl` only on musl; build in CI or a container for Linux, or leave out `--aot` to cross-compile), `--bytecode` together with `--aot`, and the AOT-only flags without `--aot`. A macro import fails the build with `TS100053`, and the CLI says to remove it or leave out `--aot`.

Measured on an M-series Mac with Bun 1.4.6-canary.1 (an HTTP app with DI, a guard, an interceptor and zod validation; a generated large app; a TCP microservice), `--compile` against `--aot`, medians:

|                                                                              | `--compile`     | `--aot`                     |
| ---------------------------------------------------------------------------- | --------------- | --------------------------- |
| Cold start to the first response, HTTP app                                   | 31.2 ms         | 22.5 ms (−28%)              |
| Cold start, large app                                                        | 44.5 ms         | 23.8 ms (−47%)              |
| Executable, HTTP app                                                         | 138.7 MB        | 64.7 MB                     |
| RSS after startup, large app                                                 | 35.3 MB         | 25.2 MB                     |
| RSS after load, HTTP app / TCP microservice                                  | 49.0 / 66.3 MB  | 40.6 / 38.3 MB              |
| HTTP req/s, `/ping` and `/json` at 64 connections                            | 97,877 / 96,328 | 96,980 / 94,543 (unchanged) |
| TCP microservice req/s at 64 in flight, client and server built the same way | 350,084         | 442,655 (+26%)              |
| Build time, HTTP app                                                         | 0.25 s          | 0.68 s                      |

What matters for a bunavel app:

- **Types are checked, and a type error stops the build.** `bun compile` relies on your types, so run `bun check` first.
- **Files the app reads at runtime aren't embedded.** `build.assets` copies them next to the executable as with `--compile`; resolve them from `dirname(process.execPath)`.
- **`process.env.NODE_ENV` is fixed at build time**, as with `--compile`. Set it when you build (`NODE_ENV=production bunavel build --aot`) if the app or a package reads it (GraphQL's introspection, health details and Bun's development mode do).
- **Code from strings is interpreted.** zod 4 compiles its parsers with `new Function`, and the executable runs that code in its interpreter, without a JIT. Call `z.config({ jitless: true })` before creating schemas. That `new Function` is also what keeps `--trim` from removing the interpreter.
- **Microservices transports.** Import a transport from its own entry (`bunavel/microservices/kafka`...), not `/all`, so the executable carries only that transport's peer. See **Transport entries**.
- **No debugger in the executable**, and stack traces point at `./src/...` paths. Debug with `bun --inspect` on the sources.
- `test/cli-aot.test.ts` covers the options and refusals; `test/cli-aot-build.test.ts` builds and runs an app with `--aot` when the Bun under test has the compiler (`TEST_BUN_AOT=/path/to/bun-canary bun test test/cli-aot-build.test.ts`), and skips otherwise.

## Testing

`bunavel/testing` builds testing modules. `Test.createTestingModule()` takes a module class, a dynamic module, or `{ imports, providers, controllers }`. Overrides are applied before anything is built, and `compile()` returns the application: `get()`, `resolve()`, `handle()`, `init()` and `close()` all work on it, with no separate step to create the application (`createNestApplication()` exists and returns the same object).

```ts
import { Test, request } from 'bunavel/testing';

const app = await Test.createTestingModule(AppModule)
  .overrideProvider(Users)
  .useValue(fakeUsers) // or .useClass(FakeUsers), .useFactory({ factory: (cfg) => ..., inject: [Config] })
  .overrideGuard(AuthGuard)
  .useValue({
    canActivate: (ctx) => ctx.headers.get('authorization') === 'test',
  })
  .compile();

await request(app)
  .get('/users/1')
  .set('authorization', 'test')
  .expect(200, { id: '1', name: 'Ada' });
const user = await request(app).post('/users').send({ name: 'Ada' }).expect(201).json<User>();
await request(app).get('/users/1').expect(403); // the fake guard refuses
await app.close();
```

- **Where overrides apply.** Everywhere the token is used: every module that registers it (deep imports and global modules too), every `inject()` in constructors and field initializers, and classes the app builds on their own, such as guards, interceptors and filters from `@UseGuards()`/`@UseInterceptors()`/`@UseFilters()` and classes passed to `app.useGlobalGuards()`. An instance passed to a decorator (`@UseGuards(new AuthGuard())`) can't be overridden. bunavel has no pipes (validation is the route's schema), so there is no `overridePipe()`.
- **Kinds.** `overrideProvider(token)` takes `useValue`, `useClass` or `useFactory({ factory, inject })`; `useFactory(() => value)` works for a factory without dependencies. `overrideGuard`, `overrideInterceptor` and `overrideFilter` take `useValue` or `useClass`. A replacement filter's own `@Catch()` decides what it catches (none: everything). `overrideModule(Mod).useModule(Other)` swaps a module wherever it is imported, including in `exports`. Modules are matched by reference: pass the same `forRoot()` object the app imports, since a new call creates a different module.
- **Overrides that match nothing fail** instead of being ignored. `compile()` throws for an `overrideModule()` that matched no import, and names the usual mistake: the class was passed when the app imports `X.forRoot()`, or a new `forRoot()` object was passed. It also throws for an `overrideProvider()` token that no module registers. A class can first be used late (as a guard, interceptor, filter or controller, or through `moduleRef.resolve()` inside a handler), so an unused class override is reported as a warning by `close()`.
- **Scopes.** `useClass` and `useFactory` keep the original's scope unless the replacement declares its own (`@Injectable({ scope })`). `useValue` is a singleton. A factory can't replace a class that no module registers (a guard used only in `@UseGuards()`), because singleton factories are awaited during boot; that fails at `init()` with a message saying so.
- **Typed.** `useValue` must be the token's type, `useClass` a class of it, and a factory's arguments are typed from `inject`. A guard override must have `canActivate`, an interceptor override `intercept`, a filter override `catch`. A partial fake needs a cast (`fake as unknown as Users`).
- **Auto-mocking.** `.useMocker((token) => ...)` is called once for each dependency no module provides, and its value is shared by every module (`app.get(token)` returns it). Returning `undefined` leaves the token unresolved, which gives the usual error. Optional injections (`inject(X, { optional: true })`) and `REQUEST` are never mocked, and mocks get no lifecycle hooks.

  ```ts
  const app = await Test.createTestingModule({ controllers: [CatsController] })
    .useMocker((token) => (token === CatsService ? { findAll: mock(() => ['test']) } : undefined))
    .compile();
  ```

- **Request-scoped providers.** `app.resolve(Token)` builds a request-scoped or transient provider in a new scope on each call, so two calls give different instances (`REQUEST` is undefined there). Pass a scope to share instances or set the request: `app.resolve(Token, new RequestScope(fakeCtx))`, then `scope.end()` to run `onRequestDestroy`. `close()` ends the scopes `resolve()` created on its own (those that built something), and `resolve()` throws after `close()`. A token no module provides goes to the mocker, as with `get()`.

  ```ts
  @Injectable({ scope: Scope.REQUEST })
  class Tenant {
    readonly id = inject(REQUEST).headers.get('x-tenant');
  }

  const app = await Test.createTestingModule(AppModule)
    .overrideProvider(Tenant)
    .useClass(FakeTenant) // still request-scoped: FakeTenant declares no scope
    .compile();
  expect(app.resolve(Tenant)).not.toBe(app.resolve(Tenant));
  await request(app).get('/invoices').set('x-tenant', 't1').expect(200); // one FakeTenant per request
  ```

- **Lifecycle.** As with `Bunavel.create()`: `compile()` runs `onModuleInit`, `init()` (or the first request) compiles routes and runs `onApplicationBootstrap`, and `close()` aborts `SHUTDOWN_SIGNAL` and runs `beforeShutdown`, `onModuleDestroy`, `beforeApplicationShutdown` and `onApplicationShutdown`. Nothing listens, so nothing else needs closing. `await using app = await Test.createTestingModule(M).compile()` closes it when the block ends. Each `compile()` builds a new container, so testing modules in one process (or from one builder) share no instances.
- **`request(app)`** works with any app, including one from `Bunavel.create()`. `.get/.post/.put/.patch/.delete/.head/.options(path)`, then `.set(name, value)` or `.set({...})`, `.query({...})` and `.send(body)`: objects are sent as JSON, while strings, `FormData`, `URLSearchParams`, `Blob`s and buffers are sent as is. `.send(undefined)` sends no body. `.expect(status)`, `.expect(status, body)` (deep-equal to the parsed JSON, or the exact text for a string; an `undefined` body checks nothing), `.expect(header, string | RegExp)` and `.expect((res) => ...)` are checked in order. A repeated header is compared as `Headers.get()` joins it (`a, b`), except `set-cookie`, which passes if any one cookie matches. Once the request is sent (awaited), `.expect()`, `.set()`, `.send()` and `.query()` throw. A failure names the request and shows what came back, and its stack points at the `.expect()` line. Awaiting gives `{ status, ok, headers, text, body, response }`; `.json<T>()` and `.text()` return the body; `.json()` on an empty or non-JSON body fails with the request named. The body is read in full, so for a stream (SSE) use `app.handle()` and read it yourself.
- **Imports.** `Test` is also exported from `bunavel` for existing code. Prefer `bunavel/testing`: bundlers drop the unused root export, so production builds don't include it.

### Requests without a port

`app.handle()` sends a request through the same compiled handlers `listen()` serves, so guards, validation, interceptors, filters and 404s all behave identically. `request(app)` is built on it. Routing follows Bun's rules: exact paths, then static over `:param` over `*`, and HEAD falls back to GET. A test checks this against a live `Bun.serve`. WebSocket upgrades answer 426; use `listen()` for those.

```ts
const res = await app.handle('/users', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'Ada' }),
});
expect(res.status).toBe(201);
```

## Storage

`bunavel/storage` wraps Bun's native S3 client (`Bun.S3Client`, no AWS SDK). It works with AWS S3, R2, MinIO, Tigris and other S3-compatible services.

```ts
@Module({
  imports: [
    StorageModule.forRoot({
      endpoint: 'https://<account>.r2.cloudflarestorage.com', // shared by every S3 disk below
      accessKeyId,
      secretAccessKey,
      disks: {
        uploads: { bucket: 'uploads' },
        backups: { bucket: 'backups', region: 'eu-west-1' },
      },
      default: 'uploads',
    }),
  ],
})
class AppModule {}

class Avatars {
  private readonly storage = inject(Storage);

  async save(id: string, file: File) {
    await this.storage.write(`avatars/${id}`, file, { type: file.type }); // default disk
    return this.storage.presign(`avatars/${id}`, { expiresIn: 3600 });
  }
  backup(key: string, data: Blob) {
    return this.storage.disk('backups').write(key, data);
  }
}
```

- **Options are Bun's `S3Options`.** `forRoot()` with no options uses `Bun.s3`, which reads `S3_*` / `AWS_*` env vars. `forRootAsync({ imports, inject, useFactory })` works as it does in the other modules. Without `disks`, the top-level options build a single disk named `default`.
- **Methods.** `write`, `text`, `json`, `bytes`, `stream`, `exists`, `stat`, `delete`, `list(prefix | options)` (one page; follow `nextContinuationToken`) and `presign(key, { expiresIn, method })`. On S3 disks, `file(key)` returns the native lazy `S3File`.
- **Serving files.** `new Response(storage.file(key))` answers with a **302 redirect to a presigned URL**. That is Bun's behaviour. To proxy the bytes yourself, return `new Response(storage.stream(key))`.
- **Missing keys** reject with an error whose `code` is `'NoSuchKey'`. `delete()` of a missing key succeeds.
- **Keys** are normalized the way Bun's client sends them (backslashes become `/`; leading and trailing slashes are dropped, so `dir/` is stored as `dir`). Empty keys, `.`/`..` segments and URL-like keys (`s3://`, `https://`, any `scheme://`) are rejected, so a key built from user input can't leave the bucket path. `list()` prefixes get the same leading-slash handling. Without an explicit `type`, the content type comes from the key's extension, not from the data.
- **Shared options.** Top-level options apply to every disk configured with S3 options, including `sessionToken`, `acl` and `virtualHostedStyle`; set those per disk when disks point at different providers. An `undefined` per-disk value (an unset env var) keeps the shared one.
- **Tests.** A disk can be a `Disk` instance, so `new Storage({ disks: { default: new MemoryDisk() } })` works with `overrideProvider(Storage).useValue(...)`. `MemoryDisk` passes the same behaviour suite as a real S3 disk. It has no `file()`, so code that should run against both should use `stream()` and `bytes()`.

## Redis pub/sub

`RedisModule.forRoot()` also provides `RedisPubSub` (`RedisModule.pubsub('name')` for a named connection). A Bun `RedisClient` with subscriptions can't run other commands, so subscriptions get their own connection, made with Bun's `duplicate()` on the first `subscribe()`. The shared `Redis` client keeps working, and `publish()` goes through it.

```ts
class Orders {
  private readonly pubsub = inject(RedisPubSub);

  async watch() {
    const off = await this.pubsub.subscribe('orders', (message, channel) => {});
    await this.pubsub.publishJson('orders', { id: 1 }); // or publish(channel, string)
    await off(); // UNSUBSCRIBEs once the channel's last handler is gone
  }

  @OnRedisMessage('orders:created', { json: true }) // subscribed at app.listen() / app.init()
  onCreated(order: { id: number }) {}
}
```

- **Handlers.** `subscribe(channel | channels, handler)` resolves once Redis confirms, to an idempotent unsubscribe function. Several handlers on a channel share one `SUBSCRIBE`. A handler that throws or rejects is logged (`pubsub.logger`) and doesn't affect the others or the connection; without this, Bun reports it as an uncaught error. `subscribeJson()` parses each message and logs and skips invalid JSON.
- **Reconnects.** Bun reconnects a dropped connection but doesn't restore its subscriptions, so `RedisPubSub` re-sends them on every reconnect. If Bun gives up (`maxRetries`), it retries at once, then backs off from `pubsub.reconnectDelay` (default 1000 ms, doubling to 30 s), warning at most every 30 s. `duplicate()` would copy the base connection's `idleTimeout`, after which Bun never reconnects, so when it is set the subscriber is built without it. Messages published while disconnected are lost: Redis pub/sub delivers at most once. Use a stream or a queue when every message matters. A channel the Redis user may not read (ACL `NOPERM`) makes Bun close the subscriber connection, so that `subscribe()` rejects with `Connection closed` rather than the server's message; other channels are restored on the reconnect.
- **Shutdown** closes the subscriber connection in `onApplicationShutdown`; later `subscribe()` calls reject.
- **No pattern subscriptions.** Bun 1.4.5 sends `PSUBSCRIBE` but never passes the matching messages to a listener, so there is no `psubscribe()` here.

## Events

`bunavel/events` has in-process events that decouple one part of the app from another. It isn't a queue: nothing is persisted or retried. It has no dependencies (no `eventemitter2`).

```ts
declare module 'bunavel' {
  interface Register {
    events: { 'order.created': Order; 'order.paid': { id: string; at: Date } }; // optional
  }
}

@Module({ imports: [EventsModule.forRoot()] }) // global; or forRoot({ wildcard: false, delimiter: ':' })
class AppModule {}

class Orders {
  private readonly events = inject(EventEmitter);

  async create(input: NewOrder) {
    const order = await this.save(input);
    this.events.emit('order.created', order); // typed: a wrong payload is a compile error
    const results = await this.events.emitAsync('order.created', order); // waits for every listener
  }
}

class Mailer {
  @OnEvent('order.created')
  welcome(order: Order) {} // parameter checked against Register

  @OnEvent(['order.created', 'order.paid'], { async: true })
  audit(payload: unknown, event: string | symbol) {} // second argument: the event name

  @OnEvent('order.**', { suppressErrors: false, prependListener: true })
  everything(payload: unknown) {}
}

const off = events.on('user.*', (user, event) => {}); // also once(), off(), removeAllListeners()
off();
```

- **Listeners.** `@OnEvent(name | names, options)` on a provider or controller method, or `on()`/`once()` at runtime (they return an unsubscribe function). A listener gets `(payload, eventName)`. Listeners run synchronously in registration order; `prependListener` puts one first; `async: true` runs it after the current task (`setImmediate`), so `emit()` returns first. A listener added or removed during an emit (`once` ones included) applies from the next one; a `once` listener is never called twice, even by a nested emit. `emit()` returns whether any listener ran.
- **Wildcards.** On by default. With the `.` delimiter, `*` matches one segment and `**` any number, including none: `order.*` matches `order.created`, `order.**` also matches `order` and `order.item.added`, and `**` matches every string name. Symbol names are exact: they never match a pattern. Only whole segments are wildcards (`order*` is a plain name), and `*` also matches an empty segment (`order.*` matches `order.`). An exact name is one `Map` lookup. With wildcard listeners, each emitted name's matching list is computed once and cached until listeners change.
- **Typing.** Register `events` in the app's `Register` (as for `user`, `policies`...) and `emit()`, `emitAsync()`, `on()` and `@OnEvent()` check payloads for those names. Several names give a union. Other names and wildcard patterns still work with an `unknown` payload, and their listeners may declare whatever type they expect. A name typed as a union (`'order.created' | 'order.paid'`) isn't correlated with its payload (a TypeScript limitation): a payload for either name is accepted, so emit with a literal name.
- **Errors.** A listener that throws or rejects is logged with the event and listener (`listener Mailer.welcome for "order.created" failed`) and never stops the other listeners. `emit()` never throws and never leaves an unhandled rejection because of a listener. `emitAsync()` resolves with every result (`undefined` for a failed listener). With `suppressErrors: false` on a listener, its error makes `emitAsync()` reject once every listener has settled; further failures are logged. `emit()` still only logs it. Pass `logger` to `forRoot()` to route the logs.
- **Ready before bootstrap.** Every provider and controller is built before the first `onModuleInit` hook, so their `@OnEvent` listeners are registered then. Guards, interceptors and filters that only routes use are built by `app.init()` (or `listen()`), and registered at the latest when bootstrap starts. Until bootstrap is over, every `emit()` first registers listeners of anything built since, so no readiness watcher is needed. An event emitted from an `onModuleInit` hook reaches every provider and controller listener; route-only guards, interceptors and filters don't exist yet then, so they hear events from `onApplicationBootstrap` on. A listener's own `onModuleInit` may not have run yet either, so emit in `onApplicationBootstrap` when listeners depend on their own init. Don't emit from a constructor: providers built after it aren't registered yet.
- **Singletons only.** A request-scoped (declared or bubbled) or transient class with `@OnEvent` fails boot, naming the chain, like `@Cron` and `@OnRedisMessage`. `@OnEvent` on a static or `#private` method throws. An override decorated again replaces all of the parent's events for that method (re-list any you still want); an undecorated override keeps it (and runs the override).
- **Shutdown.** In its `beforeApplicationShutdown`, the emitter waits for listeners still running (async ones, returned promises) for up to `shutdownTimeout` (default 10 s, finite and >= 0). Emit shutdown events from `onModuleDestroy`: those are drained. Listeners started later (another provider's `beforeApplicationShutdown` that runs after the emitter's, or `onApplicationShutdown`) aren't waited for, and may find no listeners. In `onApplicationShutdown` it removes every listener, decorated or manual, so nothing outlives the app and apps in the same process (tests) never share listeners. After that, `emit()` does nothing and `on()`/`once()` throw. `events.idle()` waits for running listeners in tests.
  - **Closing from a listener.** A listener that `await`s `app.close()` is still running while the emitter drains, so shutdown waits for it until `shutdownTimeout` and logs a timeout (with a hint). Call `void app.close()` (or `enableShutdownHooks()` and send a signal) without awaiting it in the listener.

## CQRS

`bunavel/cqrs` separates writes (commands), reads (queries) and what happened (events), each sent through a bus to handlers that are ordinary providers. Sagas turn events into commands, and `AggregateRoot` records the events a domain object applies until you commit them. It is in-process and has no dependencies: sagas use async iterables, not RxJS.

```ts
class CreateOrder extends Command<Order> {
  // Command<T>: execute() resolves to T
  constructor(readonly items: Item[]) {
    super();
  }
}
class GetOrder extends Query<Order | undefined> {
  constructor(readonly id: string) {
    super();
  }
}
class OrderPlaced {
  constructor(readonly orderId: string) {}
}

@CommandHandler(CreateOrder)
class CreateOrderHandler implements ICommandHandler<CreateOrder> {
  private readonly publisher = inject(EventPublisher);
  private readonly repo = inject(OrderRepository);
  async execute({ items }: CreateOrder) {
    const order = this.publisher.mergeObjectContext(Order.create(items)); // apply(new OrderPlaced(...))
    await this.repo.save(order);
    await order.commit(); // publishes the recorded events
    return order; // must be an Order: checked against Command<Order>
  }
}

@EventsHandler(OrderPlaced)
class SendReceipt implements IEventHandler<OrderPlaced> {
  async handle(event: OrderPlaced) {}
}

class Shipping {
  @Saga()
  ship = (events: EventStream) => events.ofType(OrderPaid).map((e) => new ShipOrder(e.orderId));
}

@Module({
  imports: [CqrsModule.forRoot()], // global; forRoot({ logger, shutdownTimeout, sagaQueueWarnAt })
  providers: [CreateOrderHandler, SendReceipt, Shipping],
})
class OrdersModule {}

const order = await commandBus.execute(new CreateOrder(cart)); // Order
const found = await queryBus.execute(new GetOrder(order.id)); // Order | undefined
await eventBus.publish(new OrderPlaced(order.id)); // resolves when its handlers settle
```

- **Handlers.** `@CommandHandler(C)`, `@QueryHandler(Q)` and `@EventsHandler(E1, E2...)` go on classes listed in any module's `providers` (also as `useClass`, `useFactory` or `useValue`). Command and query handlers implement `execute(message)`, event handlers `handle(event)`; a decorated class without that method throws where it is defined. A class listed in several modules registers once. They are registered while the app initialises, once every provider is built; a dispatch from any `onModuleInit` hook registers them first, so it already reaches every handler. A dispatch while providers are still being built (from a constructor, a field initializer or a provider factory, even after an `await` in an async one) is refused (rejected, or thrown by `publish()`): providers built after it would be missed. A subclass of a handler isn't a handler unless it is decorated itself. Stacking decorators lets one class handle several commands, or be both a command and an event handler.
- **Overrides and mocks.** The decorated class used as the token decides what a provider handles, so `overrideProvider(CreateOrderHandler).useValue({ execute })`, `.useClass(UndecoratedFake)` or a factory (request-scoped ones included) keeps handling `CreateOrder`. A singleton replacement without the method (`execute`, or `handle`) fails boot, naming the handler.
- **Boot errors stick.** A duplicate handler or a broken saga fails boot. If an early dispatch caught the error, boot still fails, and every later dispatch rejects with the same error: the app never runs half-registered. Importing `CqrsModule` without `forRoot()` anywhere in the app fails boot with an error that says so.
- **Routing by class.** Messages are class instances, matched by their exact class: a subclass needs its own handler. A plain object, a primitive or `null` is refused with a `TypeError` (a rejection from `execute()`, a throw from `publish()`).
- **Commands and queries have exactly one handler.** Two handlers for one class fail boot with `DuplicateHandlerError`, naming both and their modules. `execute()` with no handler rejects with `CommandHandlerNotFoundError` (or `QueryHandlerNotFoundError`), which names the class and the decorator to add. `execute()` never throws synchronously: a handler's error, sync or async, rejects it.
- **Typed results.** For `Command<T>` / `Query<T>`, `execute()` resolves to `T`, and the decorator checks that the handler's `execute` takes the message and returns `T` (or a promise of it), so a mismatch is a compile error. The type is a phantom: nothing is added to instances. A plain class gives `unknown`, or what you state: `execute<number>(new Ping())`. `execute()` takes that one type argument, the result (not the message type); stating a different result for a typed command is an error. A `Query<T>` can't go through the `CommandBus` or have a `@CommandHandler`, nor a `Command<T>` the `QueryBus` or a `@QueryHandler`. `@EventsHandler(A, B)` requires `handle()` to take `A | B`.
- **Events reach every handler.** `publish(event)` hands the event to every saga, then starts each handler of the event's class synchronously, in registration order. Sagas get it first, so an event a handler publishes while handling this one reaches them after it. It returns a promise that resolves when those handlers settle and never rejects because of one. `publish()` takes one event (an array is refused, pointing to `publishAll()`); `publishAll(events)` checks every event first and publishes nothing if one is invalid. An event without handlers is fine.
- **Unhandled exceptions.** An event handler's error, a saga's crash and a failed command from a saga go to the `UnhandledExceptionBus` as `{ exception, cause, source: 'event-handler' | 'saga' | 'saga-command', handler: 'Class.method' }`. They never reach the publisher or stop other handlers. `subscribe(fn)` returns an unsubscribe function, which also has `.unsubscribe()`. With no subscriber, each one is logged (`forRoot({ logger })`, default `console`); a throwing subscriber is logged too.
- **Sagas.** `@Saga()` on a method or a function-valued property of a singleton provider. It is called once at boot with an `EventStream` of every published event, and returns the commands to dispatch: an async iterable (an `EventStream` chain or an `async function*`), an iterable, or anything with `subscribe()` (an RxJS Observable works, including `from(events)`). `EventStream` has `ofType(...classes)` (matches subclasses too), `filter`, `map`, `flatMap` and `tap`, each lazy and taking async callbacks. Yielded `null`/`undefined` are skipped. Commands it yields go through the `CommandBus` without blocking the saga; their failures go to the `UnhandledExceptionBus`.
  - **Every saga sees every event, serially.** Each saga has its own queue and takes one event at a time, in publish order, so `publish()` never waits for a saga and a slow saga only delays itself. While the saga reads its stream the queue is unbounded: when it falls `sagaQueueWarnAt` events behind (default 10,000), a warning is logged, once until it catches up. While it isn't reading (async setup before its first loop, a restart, a gap between two loops), up to `sagaQueueWarnAt` events are held for it; past that, events are dropped and a warning says so, once per saga. A saga that has finished (its output completed) holds nothing and is forgotten. Async setup is safe:

    ```ts
    @Saga()
    async *reminders(events: EventStream) {
      const rules = await this.loadRules(); // events published meanwhile are held
      for await (const e of events.ofType(OrderPlaced)) {
        if (rules.remind(e)) yield new SendReminder(e.orderId);
      }
    }
    ```

    `eventBus.idle()` and shutdown wait for held and queued events to be taken, and for the one a saga is working on: a saga stuck on an event keeps `idle()` pending and delays shutdown until `shutdownTimeout`, which then logs how many events it dropped, per saga, and which sagas weren't reading. Two exceptions: a saga that left its loop on its own (`break`, `return`) isn't waited for, since nothing says it will read again (it keeps at most `sagaQueueWarnAt` of what it left queued); and shutdown doesn't wait for a saga that never read its stream before shutdown began (`idle()` still does, so tests see async setup finish).

  - **A failing saga restarts.** If the stream throws (or the observable errors), the error is reported and the saga is called again with a fresh stream over the same queue: only the event in flight is lost, and the failed run's observer is ignored from then on. A run that fails before taking any event is reported and the saga ends, so it can't spin. A saga that throws or returns something unusable at boot fails boot. Sagas start after every handler is registered, so a saga that dispatches while it starts (RxJS `of(cmd)` or `startWith(cmd)`) reaches its handler whatever the provider order. The stream can be iterated by one loop at a time; `ofType()` takes several classes for the cases that would need two.
- **Aggregates.** Extend `AggregateRoot<Events>`. `apply(event)` records the event and calls `on<EventClassName>(event)` if the aggregate has one; `apply(event, true)` (or `{ fromHistory: true }`) only calls it, and `{ skipHandler: true }` only records. `loadFromHistory(events)` replays stored events. `getUncommittedEvents()` returns a copy, `uncommit()` drops them, and `commit()` publishes them with `publishAll()` and clears them, resolving once their handlers settle; events applied meanwhile wait for the next commit. If `publishAll()` throws, `commit()` rejects and keeps the batch. `apply()` refuses anything that isn't a class instance at once. Until merged, publishing does nothing. `eventPublisher.mergeObjectContext(aggregate)` merges one instance (non-enumerable, so keys, JSON and `structuredClone` see only state); `mergeClassContext(Account)` returns a subclass with the same name whose instances publish. With `autoCommit = true`, `apply()` publishes each event at once. The recorded events are in private fields, so `JSON.stringify(aggregate)` shows only your state. Override `getEventHandler()` or `getEventName()` to change the method lookup.
- **Scopes.** Handlers may be request-scoped (declared, or bubbled from a request-scoped dependency) or transient. A request-scoped handler is built for each dispatch in a new `RequestScope`, ended (`onRequestDestroy`) once the handler settles, even when it fails. Pass `{ scope }` as the last argument of `execute()` or `publish()` to resolve in your scope instead, sharing its instances and its `REQUEST`; the bus doesn't end it. A transient handler gets one instance at boot. A saga needs a singleton: on a request-scoped class it fails boot, naming the chain.
- **Shutdown.** In its `beforeApplicationShutdown` the `EventBus` waits up to `shutdownTimeout` (default 10 s) for running event handlers and saga commands, and for every saga to take its queued events (see the saga exceptions above); past that it logs how many are still running and how many queued saga events it drops, naming each saga. In `onApplicationShutdown` sagas stop: their streams end, subscriptions are unsubscribed, nothing they yield later is dispatched and later events don't reach them. `eventBus.idle()` waits for the same work in tests. Apps in one process never share handlers.
- **Durable events.** The buses are in-process: an event lives in memory until its handlers run. For an event that must survive a crash, write it to the [outbox](#transactional-outbox) in the same transaction as the aggregate, and in an `@OnOutboxMessage` handler rebuild the event from its JSON payload and `eventBus.publish()` it.

## Inngest

`bunavel/inngest` serves [Inngest](https://www.inngest.com/docs) functions from provider methods. Inngest runs durable, multi-step workflows: Inngest stores each `step.run()` result, retries a failed step on its own, and lets a function sleep for days or wait for another event, with no worker or Redis of yours involved. Use it for workflows that span time or services (onboarding sequences, payment flows, fan-out with retries). For plain background jobs on your own Redis, use `@bunavel/queue` (BullMQ).

The functions are provider methods with DI, and the handler is mounted for you:

```ts
export const orderPlaced = eventType('shop/order.placed', {
  schema: z.object({ orderId: z.string() }),
});
export const events = [orderPlaced];
declare module 'bunavel' {
  interface Register {
    inngestEvents: typeof events;
  }
} // types send()

class Orders {
  private readonly payments = inject(Payments);

  @InngestFunction({
    id: 'process-order',
    triggers: [orderPlaced],
    retries: 3,
    concurrency: 10,
  })
  async process({ event, step }: InngestContext<[typeof orderPlaced]>) {
    const charge = await step.run('charge', () => this.payments.charge(event.data.orderId));
    await step.sleep('wait-a-day', '1d');
    await step.run('follow-up', () => this.payments.receipt(charge.id));
  }
}

@Module({
  imports: [InngestModule.forRoot({ id: 'my-app', events, functions: [helloWorld] })], // serves /api/inngest
  providers: [Payments, Orders],
})
class AppModule {}

await inject(Inngest).send({
  name: 'shop/order.placed',
  data: { orderId: 'o_1' },
}); // typed and validated
```

- **Functions.** `@InngestFunction(options)` takes everything `createFunction()` does: `triggers` (`eventType()`, `cron()`, `invoke()`), `concurrency`, `throttle`, `debounce`, `rateLimit`, `retries`, `cancelOn` and so on. The method gets the SDK's context (`event`, `step`, `runId`, `attempt`, `logger`...). Type it with `InngestContext<triggers>`: a context that doesn't match the triggers is a compile error. An `onFailure` in the options runs with the provider instance as `this` too (declare it `onFailure(this: Orders, { error, event }) {}`), so it can use injected services. Methods are collected at bootstrap. Boot fails if such a class is request-scoped or transient, or if two functions share an id. Functions made with `inngest.createFunction()` go in `functions`, and their ids are checked against the methods' too, so code ported from Inngest's guides works unchanged. Create them on a client with the same `id`. A subclass that re-decorates an overridden method replaces the inherited function. A decorated base method inherited by two providers registers the same id twice, which fails boot.
- **Events.** Event types are the SDK's own `eventType()`, with any Standard Schema (zod, valibot...) or `staticSchema<T>()`. Once they are registered in `Register['inngestEvents']`, `send()` accepts only those names, with their data, plus any `eventType().create()` result. Passing the same list as `events` also validates plain `{ name, data }` payloads before they are sent, as `.create()` does. Triggers written as `{ event: 'name' }` for a registered event are typed like its `eventType()`. Data that fails its schema makes `send()` reject with an `InngestEventValidationError` (`eventName`, and the schema's `issues`: `{ message, path }`), and nothing is sent. With `app.mapErrors(validationErrors())`, a handler that lets it through answers 400 with those issues, like any other schema error.
- **The client.** `inject(Inngest)` is the SDK's `Inngest` client (`send()`, `createFunction()`...). `InngestModule.forRoot()` takes every client option; `forRootAsync({ imports, inject, useFactory })` reads them from DI. `InngestRegistry` lists the served functions.
- **The route.** The SDK's Bun handler (`inngest/bun`) is mounted at `path` (default `/api/inngest`), on that exact path, for GET (introspection), POST (runs) and PUT (sync). `path: null` mounts nothing, for an app that only sends events (it is the default with `mode: 'connect'`, see [Connect](#connect)). The route has no body limit of its own: only `listen({ maxRequestBodySize })` applies (Bun's default is 128 MB, and an Inngest run's state is at most 32 MiB). `app.use()` middleware runs on it, so an auth middleware must let it through (Inngest signs its requests instead). Middleware that reads the raw `ctx.req` body breaks mounted routes, this one included, because the body can only be read once. For a run (POST), the idle timeout is turned off once the request body has been read in full, because a step can run longer than Bun's `idleTimeout`; an upload that stalls is still reset. After the run it is set back to the module's `idleTimeout` (default 10 s, Bun's default), so keep that equal to `listen({ idleTimeout })`.
- **Local development.** Run the dev server and point it at the app: `bunx inngest-cli@latest dev -u http://localhost:3000/api/inngest`, or `docker run -p 8288:8288 inngest/inngest inngest dev -u http://host.docker.internal:3000/api/inngest`. Start the app with `INNGEST_DEV=1` (or `isDev: true`), since the SDK defaults to cloud mode. The dev UI is at http://localhost:8288.
- **Production.** Set `INNGEST_SIGNING_KEY` and `INNGEST_EVENT_KEY` from the Inngest dashboard (plus `INNGEST_SIGNING_KEY_FALLBACK` while rotating keys). The client reads them from the environment; `signingKey` and `eventKey` options also work. In cloud mode, every request to the route (runs, introspection and syncs) must carry Inngest's signature, and unsigned ones get a 401. The SDK on its own accepts unsigned syncs and registers the URL built from the request's `Host` header, so anyone could point Inngest at another host. bunavel turns that off unless you set `serve: { enableUnauthedSync: true }` or `INNGEST_ENABLE_UNAUTHED_SYNC=true` (or `1`; any other value, empty included, leaves it off). After a deploy, sync the app from the Inngest dashboard or with its REST API (`POST /v2/apps/{appId}/syncs`): Inngest then calls the route, and the SDK accepts signed syncs. If a sync gets a 401, check that `INNGEST_SIGNING_KEY` is the key of the environment you're syncing to before reaching for `enableUnauthedSync`. Set `serve: { serveOrigin: 'https://api.example.com' }` (or `INNGEST_SERVE_ORIGIN`) so the URL Inngest is given comes from your config, not the `Host` header, with the right scheme behind a proxy that terminates TLS; add `servePath` if the proxy changes the path.

### Testing Inngest functions

`bunavel/inngest/testing` runs a function the app serves without Inngest or a dev server, on [`@inngest/test`](https://www.inngest.com/docs/reference/testing) (install it as a dev dependency: `bun add -d @inngest/test`). It runs the real handler, bound to its provider instance, so a provider replaced in a testing module is what the handler calls. The app doesn't need `init()`: nothing is mounted, synced or connected. Production code doesn't load this subpath or `@inngest/test`.

```ts
import { testInngestFunction } from 'bunavel/inngest/testing';

const app = await Test.createTestingModule(AppModule)
  .overrideProvider(Payments)
  .useValue(fakePayments)
  .compile();

const run = await testInngestFunction(app, 'process-order', {
  events: [orderPlaced.create({ orderId: 'o_1' })], // or { name, data }; several = a batch
  steps: {
    'wait-for-approval': () => ({
      name: 'shop/order.approved',
      data: { by: 'ada' },
    }), // null = timed out
    ship: () => ({ trackingNo: 'T1' }), // a step.invoke() result
  },
});
expect(run.result).toEqual({ status: 'shipped' }); // or run.error
expect(run.calls.map((c) => [c.tool, c.id])).toEqual([
  ['run', 'charge'],
  ['sleep', 'wait-a-day'],
  ['waitForEvent', 'wait-for-approval'],
  ['invoke', 'ship'],
]);
expect(await run.state.charge).toEqual({ id: 'ch_1' }); // each step's outcome, by id
```

- **Steps.** `step.run()` callbacks run for real, once each: the handler is re-run per step and earlier results are memoized, as Inngest does. `steps: { id: () => value }` mocks a step of any kind: it isn't run, and the handler gets the mock's value. A mock that throws fails the step as if it ran out of retries, so the handler gets a `StepError`. Mocks aren't JSON round-tripped and a `waitForEvent` mock isn't checked against the event's schema.
- **Repeated ids.** A step id used more than once in a run (a loop) is numbered by the SDK: `work`, then `work:1`, `work:2`... Mock, read `state` and match `calls` by those ids: `steps: { 'work:1': () => { throw new Error('second pass fails') } }`.
- **Steps that wait.** Unlike a bare `@inngest/test` engine, which hangs on them, an unmocked `step.sleep()` or `step.sleepUntil()` returns at once, and an unmocked `step.sendEvent()` sends nothing and returns `{ ids }`. An unmocked `step.sendSignal()` returns `{}`. An unmocked `step.waitForEvent()`, `step.waitForSignal()`, `step.invoke()`, `step.fetch()` or `step.ai.infer()` fails the run with an error that names the step to mock. `step.fetch()` has no id of its own: it is recorded and mocked as `step.fetch: <host>` (`'step.fetch: api.example.com': () => new Response('{}')`). `step.ai.infer()` and `step.ai.wrap()` are recorded (tools `ai.infer`, `ai.wrap`) and mockable by id; an unmocked `ai.wrap()` runs its function.
- **Result.** `result` (what the handler returned) or `error` (what it threw, serialized like Inngest does: `{ name, message, stack }`), `calls` (every step tool call of the final execution, in order: `{ tool, id, args }`), `state` (each step's outcome as a promise, by id) and `ctx` (the handler's context, where `ctx.step.*` are `@inngest/test` spies: read `ctx.step.run.mock.calls`, since bun's `toHaveBeenCalled` matchers accept only bun mocks).
- **Retries aren't run.** A step or handler that throws ends the run with `error` (Inngest would retry it), and `onFailure` handlers don't run. `attempt: 2` runs the handler as that attempt, to test code that depends on it. `NonRetriableError` comes back as `error` with its name.
- **Logs.** The SDK logs every failed step ("Inngest step error", with a stack). Most failures in tests are on purpose, so that line is dropped while the run executes, unless the app gave the client a `logger`.
- **`onFailure`** isn't run by the engine. Test it through the served route, or call the method's logic directly.
- **The engine.** `createInngestTestEngine(app, id, options)` returns the `@inngest/test` engine with the same behaviour, for `executeStep(id)` and `clone()`. `executeStep()` only reaches steps that run: on a mocked step it rejects.

### Connect

`mode: 'connect'` runs the functions over [Inngest Connect](https://www.inngest.com/docs/setup/connect): instead of Inngest calling `/api/inngest`, the app opens an outbound WebSocket to Inngest (`connect()` from `inngest/connect`) and steps run over it. Use it for long-running workers without a public URL or ingress. It needs a long-running process (not serverless).

```ts
InngestModule.forRoot({
  id: 'my-app',
  events,
  appVersion: process.env.GIT_SHA, // client option: lets rolling deploys hand over
  mode: 'connect',
  connect: {
    instanceId: process.env.HOSTNAME, // default: the machine's hostname
    maxWorkerConcurrency: 20, // default: no limit
    shutdownTimeout: 30_000, // bunavel's: how long app.close() waits for in-flight steps
    failOnError: false, // bunavel's: true makes bootstrap wait for the first connection
  },
});

// A readiness check (Connect is outbound, so serve one yourself)
@Controller('/ready')
class Ready {
  private readonly inngest = inject(InngestRegistry);

  @Get()
  check() {
    if (this.inngest.connectionState !== 'ACTIVE') throw new HttpException(503, 'Not connected');
    return { ok: true };
  }
}
```

- **Options.** `connect` takes the SDK's `connect()` options except `apps`, passed through as they are: `instanceId` (also `INNGEST_CONNECT_INSTANCE_ID`; workers sharing one share its concurrency limit), `maxWorkerConcurrency` (also `INNGEST_CONNECT_MAX_WORKER_CONCURRENCY`), `gatewayUrl` (also `INNGEST_CONNECT_GATEWAY_URL`), `isolateExecution` (default `true`: the WebSocket, heartbeats and leases run in a worker thread, so a blocking handler doesn't drop the connection; handlers still run on the main thread, with DI), and the `RegisterOptions` the serve handler also takes. `handleShutdownSignals` defaults to `[]` here (the SDK's default is SIGINT/SIGTERM): the app's shutdown closes the connection, so use `app.enableShutdownHooks()`. Signing and event keys come from the client options or `INNGEST_SIGNING_KEY` / `INNGEST_EVENT_KEY`, as in serve mode.
- **Lifecycle.** The connection starts in `onApplicationBootstrap` with every collected function, like queue workers. Bootstrap doesn't wait for it: the SDK retries network and auth failures forever, so an unreachable Inngest would otherwise hang `listen()`. An error the SDK doesn't retry (a missing signing key in cloud mode, a worker thread that can't start, a gateway reply it can't read) is logged as `Inngest Connect: failed to connect` and rejects `connected()`; nothing else fails. Set `connect: { failOnError: true }` to make bootstrap wait for the first connection and fail with such an error (it then also waits while Inngest is unreachable), or `await registry.connected()` after `listen()` yourself. A close (or SIGTERM with `enableShutdownHooks()`) during that wait ends it: the connection is stopped, `init()`/`listen()` rejects and the close goes on. `inject(InngestRegistry)` has `connectionState` (`'CONNECTING'` until the first connection is up, then the SDK's `'ACTIVE'`, `'RECONNECTING'`, `'CLOSING'`, `'CLOSED'`), `connected()` (resolves with the SDK's `WorkerConnection` once active; rejects if the SDK gives up or the app closes first) and `connection` (`connectionId`, `getDebugState()`). On `app.close()`, in `beforeApplicationShutdown`, the worker stops taking steps and waits for in-flight ones, up to `shutdownTimeout` (default 30 s; a number >= 0, and above 2^31-1 ms, `Infinity` included, it waits as long as they take); a cut-off is logged. Shutdown then goes on; if the process exits before a cut-off step finishes, the step never reports back from it, so write steps to be idempotent. Closing while still connecting stops the SDK's retries (and its worker thread, and any respawn of it after a fatal error; only threads this connection's `connect()` started are touched, never the app's own or another app's), and a connection that comes up in the meantime is paused before it gets any step. One caveat: an attempt already in flight runs to its end first, so with Inngest unreachable a close can leave the process alive until that attempt gives up. In a long-running app use `app.enableShutdownHooks()`; in a script, call `process.exit()` after `app.close()`.
- **Logging.** The client's `logger` gets bunavel's lines (`Inngest Connect: connecting`, `connection active`, `failed to connect`, `closing`, `closed`) and the SDK's own (connecting, reconnecting, connection lost, draining). The SDK logs why a connect attempt failed only at debug level.
- **HTTP as well.** Nothing is mounted in connect mode unless `path` is set: `path: '/api/inngest'` serves the same functions over HTTP too, with the same security behaviour as serve mode.
- **Local development.** The dev server (`inngest dev`) includes the Connect gateway, on port 8289; start the app with `INNGEST_DEV=1` (or `isDev: true`) and it syncs itself, with no `-u` URL. With Docker, publish the gateway too: `docker run -p 8288:8288 -p 8289:8289 inngest/inngest inngest dev --no-discovery`. The dev server advertises the gateway as `ws://localhost:8289/v0/connect`, so on another port set `gatewayUrl`.
- **Bundled or compiled apps.** With `isolateExecution` on (the default), the SDK starts its worker thread from `runner.js` next to its own code. `bun build` (and `--compile`) inlines the SDK, so that file isn't there and the connection fails (`Worker thread exited with code 1 during connect`, logged with a hint). Set `connect: { isolateExecution: false }` (or `INNGEST_CONNECT_ISOLATE_EXECUTION=0`), or keep `inngest` external (`bun build --external inngest`, with `node_modules` shipped).
- **Limits.** Inngest caps concurrent worker connections per plan (see its Connect docs). Steps run on the main thread, so `maxWorkerConcurrency` is how to bound load per process.

### Forwarding in-process events

A short recipe, not a feature: an `@OnEvent` listener that turns an in-process event into an Inngest event.

```ts
class ForwardOrders {
  private readonly inngest = inject(Inngest);

  @OnEvent('order.placed', { suppressErrors: false })
  async forward(order: Order) {
    await this.inngest.send({
      name: 'shop/order.placed',
      data: { orderId: order.id },
    }); // typed and validated
  }
}

// In the service, after the transaction has committed:
await db.transaction(async (tx) => saveOrder(tx, order));
this.events.emit('order.placed', order); // or `await this.events.emitAsync(...)` to see a failed send
```

It adds no durability. The in-process event lives in memory, so a crash or deploy between `emit()` and `send()` loses it, and a failed `send()` is only logged (or rejects `emitAsync()`, with `suppressErrors: false`). Emit after the database commit, never inside the transaction, so a rolled-back write sends nothing. When an event must not be lost, write it to an outbox table in the same transaction and send from there (a `@Cron` or queue job that sends and marks rows sent), or call `inngest.send()` directly where losing it is acceptable.

## Queues

`bunavel/queue` runs on BullMQ 6: `forRoot`, `registerQueue`, `@Processor`, `@OnWorkerEvent`, `@QueueEventsListener`, `JOB_REF`. It supports BullMQ only, not the legacy Bull package. On top of that, jobs are typed by name and validated with Standard Schema, and `@Scheduled` runs a method once per tick across every instance.

```ts
export const AudioQueue = defineQueue('audio', {
  transcode: z.object({ file: z.string(), bitrate: z.number().default(128) }),
  thumbnail: z.object({ at: z.number() }),
});

@Module({
  imports: [
    QueueModule.forRoot({
      connection: process.env.REDIS_URL,
      defaultJobOptions: { attempts: 3 },
    }),
    QueueModule.registerQueue(AudioQueue), // or { name: 'email' } for an untyped queue
  ],
  providers: [Uploads, AudioConsumer, AudioEvents, Reports],
})
class AppModule {}

class Uploads {
  private readonly audio = inject(queueToken(AudioQueue)); // the BullMQ Queue, typed

  done(file: string) {
    return this.audio.add('transcode', { file }, { delay: 1000 }); // name and data are typechecked
  }
}

@Processor(AudioQueue, { concurrency: 4 }) // any BullMQ WorkerOptions
class AudioConsumer {
  @Process('transcode')
  transcode(job: JobOf<typeof AudioQueue, 'transcode'>) {
    return encode(job.data.file, job.data.bitrate); // validated: bitrate defaulted to 128
  }

  process(job: Job) {} // optional: jobs whose name has no @Process method

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error) {}
}

@QueueEventsListener(AudioQueue) // events from every process, through Redis
class AudioEvents {
  @OnQueueEvent('completed')
  onCompleted({ jobId, returnvalue }: { jobId: string; returnvalue: unknown }) {}
}

class Reports {
  @Scheduled('0 3 * * *', { tz: 'UTC' }) // or { every: 60_000 }
  nightly(job: Job) {}
}
```

- **Config.** `forRoot({ connection, prefix, defaultJobOptions, client })` takes a URL or RedisModule-style options (`{ url, tls, connectionTimeout, ... }`, defaulting to `REDIS_URL` / `VALKEY_URL`). `forRoot({ configKey: 'other', ... })` names a second config, and queues choose it with `registerQueue({ name, configKey })`. `forRootAsync({ configKey?, imports, inject, useFactory })` follows the other modules' async convention. `backendFactory` (e.g. BullMQ's `createPostgresBackend`) is passed through, along with its `connection`. By default each queue's connection is checked at boot, so a bad URL fails startup (`verifyConnection`, `healthTimeout`, default 5000 ms). Every component gets its own connections: one per Queue and FlowProducer, two per Worker (BullMQ adds a blocking one), and one per QueueEvents. (Handed a client, BullMQ's QueueEvents leaves it idle and blocks on a duplicate, so QueueModule passes it options instead and no idle connection is opened.) An app with one queue, processor, listener, flow producer and `@Scheduled` method opens 8: those 5, plus the `@Scheduled` queue and its worker's two.
- **Injection.** `inject(queueToken('email'))` returns the BullMQ `Queue`. `inject(queueToken(AudioQueue))` returns it as a `TypedQueue`, where `add`, `addBulk` and `upsertJobScheduler` only accept the declared names, each with its schema's input type. The typing exists only at compile time: the object is the Queue itself, and `TypedQueue` extends `Queue`, so it can be passed wherever a `Queue` is expected. One hole: a name typed as a union is accepted with either job's data (`q.add(name as 'a' | 'b', dataOfB)` compiles). Registering the same queue from several modules shares one Queue. `registerFlowProducer({ name })` with `inject(flowProducerToken(name))` gives a BullMQ `FlowProducer`. BullMQ's classes and types are re-exported, so `Job` and `Queue` need no separate import.
- **Validation.** Before calling a handler, the worker validates `job.data` against the job's schema and passes on the schema's output (defaults, coercions). Invalid data fails the job with an `UnrecoverableError`, so it is not retried: `Invalid data for job "thumbnail" (id 7) on queue "audio": at: Invalid input: expected number, received string`. A name the queue doesn't declare is put back instead (see **Deploys**). The producer side is checked only at compile time. In a flow, a child that fails validation leaves its parent in `waiting-children` for good, unless the child is added with `failParentOnFailure: true` (or `ignoreDependencyOnFailure` / `removeDependencyOnFailure`).
- **Dispatch.** Jobs go to the `@Process(name)` method for their name, else to `process(job)`. With neither, the job is put back for another worker (see **Deploys**), and if none takes it, it fails with an error naming the methods the class has. Handlers get `(job, token, signal)`, and what they return is the job's result. Boot fails, before any worker starts, in these cases: a `@Processor` for a queue that isn't registered, two processors for one queue, a `@Process` name that the queue's schema lacks, or a class with no handler.
- **Request-scoped processors.** A `@Processor` class that is request-scoped (declared or bubbled) gets a new scope per job. `inject(JOB_REF)` returns the job anywhere in that scope, and injecting it makes the class request-scoped. The scope ends (`onRequestDestroy`) when the job settles, whether it succeeds or fails. Transient processors also get a new instance per job, and so do request-scoped `@Scheduled` classes. `@OnWorkerEvent` and `@QueueEventsListener` need a singleton, so on a scoped class boot fails.
- **`@Scheduled` vs `@Cron`.** `@Cron` (`bunavel/schedule`) runs in every process: with three instances, a nightly job runs three times. `@Scheduled` upserts a BullMQ job scheduler, keyed `ClassName.method` (or `{ name }`), on an internal queue (`scheduler: { queue: 'bunavel-scheduled', concurrency: 10 }`). Each tick becomes one job that one instance runs. Ticks retry with `jobOptions`, survive restarts and show in the status handler. Patterns take 5 or 6 fields (BullMQ's cron-parser). Without `tz`, they use the local time zone of whichever process computes the next run. At boot, a scheduler is upserted only if its stored settings (pattern or `every`, `tz`, `limit`, `data`, `jobOptions`) changed, so restarts don't reset `limit`'s count or fire `immediately` again; changing only `immediately` is not applied to an existing scheduler. Boot never removes schedulers (see **Deploys**): call `inject(QueueRegistry).pruneSchedulers()` once every instance runs the new code to remove those no method declares, or set `scheduler: { prune: true }` to do it at every boot if versions never overlap. Apps that share a Redis must not share a scheduler queue: give each its own `prefix` or `scheduler: { queue: 'billing-scheduled' }`. Otherwise each app's worker takes the other's ticks and has to put them back.
- **Deploys.** During a rolling deploy, old and new instances share queues. A job this process can't run (a name its schema or `@Process` methods lack, or a tick for a `@Scheduled` method it doesn't have) is a job from another version, not a bad job. So it is put back, delayed, for a worker that knows it, with a warning on the first put-back. Put-backs don't count as attempts. The bound is a deadline, not a count: the job keeps being put back until `unknownJobs.maxWait` after its first put-back (default 10 minutes), then fails with an `UnrecoverableError`. The delay doubles from `unknownJobs.delay` (default 1000 ms) up to 30 s, so 10 minutes is about 24 put-backs. The first put-back is recorded in the job's log. Failing or reaching a handler closes the window there, so a later put-back (after `job.retry()` or a retryable failure) starts a new one. On a backend that can't store job logs, the bound is instead the number of put-backs the delay schedule fits in `maxWait`, counted from the job's attempt counters (stalls count too). That count never resets, so there a `job.retry()` or a retryable failure after earlier put-backs gets no new ones. A deadline matters because each put-back goes to whichever worker takes it. With 1 new instance among 10 old ones, a job misses the new one on all 25 tries (the first run and 24 put-backs) about 7% of the time (0.9^25). A 31 s budget gave 6 tries and lost about 53%. The real odds are worse, because on an idle queue the worker that put a job back usually takes it again: it is woken when the job is due, while an idle worker checks only every `drainDelay` (5 s). What makes it safe is the deadline: once every old instance has stopped, the next put-back reaches a new one. So deploy workers before producers, and set `maxWait` above your longest deploy. Invalid data for a known name is a bug, so it fails at once. `unknownJobs: { maxWait: 0 }` fails unknown jobs at once too. Boot never prunes job schedulers, because an old instance would remove the new version's schedulers and the new one would remove the old one's on every boot. Ticks for a method an instance lacks are put back the same way.
- **Lifecycle.** Workers, listeners and schedulers start in `onApplicationBootstrap`, after every module has initialized (`app.listen()` or `app.init()`). `forRoot({ manualRegistration: true })` defers that until you call `inject(QueueRegistry).register()`. On `app.close()` (or `enableShutdownHooks()`), each worker stops taking jobs and waits up to `shutdownTimeout` (default 30 s) for its active ones. That happens in `beforeApplicationShutdown`, while other modules' connections are still open. The QueueEvents listeners close next. Queues, flow producers and every connection close in `onApplicationShutdown`. A worker waits for every job it has fetched, including one whose handler hasn't started yet. If nothing is running and the worker still hasn't closed after 2 s, Redis is taken to be unreachable and its connections are dropped, so `close()` returns promptly. A job cut off by `shutdownTimeout` is logged. When its handler finishes, the worker's connections are closed again, so nothing keeps the process alive. A `register()` that fails is rolled back, so it can be called again.
- **Delivery is at least once.** A job can run more than once. A worker that crashes, loses Redis mid-job or is cut off by `shutdownTimeout` leaves the job active. When its lock expires (`lockDuration`, checked every `stalledInterval`; default 30 s each), another worker finds it stalled and runs it again, up to `maxStalledCount` times. Write handlers to be idempotent, or pass `jobId` to deduplicate adds. QueueEvents are best effort: a listener reads from the moment it starts (`$`), and events trimmed from the stream are gone.
- **Status.** `app.mount('/admin/queues', app.get(QueueStatus).fetch)` serves JSON for every queue: counts per state, `paused`, and the most recent failures (`id`, `name`, `failedReason`, `attemptsMade`, timestamps, but no job data). `?queue=audio,email` filters (404 for an unknown queue), and `?failed=20` sets how many failures to return (0 to 100, default 10). Mounts skip guards, so protect the path with path middleware, or call `inject(QueueStatus).summary()` from a guarded controller instead. For a UI, mount bull-board yourself through its Hono adapter. It isn't a dependency here, and this sketch hasn't been tested:

  ```ts
  const board = new HonoAdapter(serveStatic).setBasePath('/admin/board'); // @bull-board/hono, hono/bun
  createBullBoard({
    queues: app
      .get(QueueRegistry)
      .queues()
      .map((q) => new BullMQAdapter(q)),
    serverAdapter: board,
  });
  app.mount('/admin/board', new Hono().route('/admin/board', board.registerPlugin()).fetch);
  ```

- **Sandboxed processors** work on Bun 1.4.5, both as child processes and with `useWorkerThreads: true`. That includes a `.ts` processor file and a processor that crashes, which fails only its own job. They run outside the DI container, so `@Processor` doesn't create them. Construct BullMQ's `Worker` with a file path yourself, and close it on shutdown:

  ```ts
  new Worker('audio', join(import.meta.dir, 'transcode.ts'), {
    connection: { url },
    useWorkerThreads: true,
  });
  ```

### Redis clients

BullMQ can run on Bun's native `RedisClient` (through `createBunRedisClient`) or on ioredis. bunavel uses Bun's client wherever it passed the probes below and falls back to ioredis per component. The probes ran on Bun 1.4.5, BullMQ 6.7.12 and Redis 7.2, with plain BullMQ, killing connections with `CLIENT KILL` and restarting Redis with AOF on:

| Probe                                                                | Bun client                                                                              | ioredis                           |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------- |
| Worker: `CLIENT KILL` while busy (200–310 jobs)                      | pass: none lost; 0–3 jobs in flight lost their lock and waited for stall recovery       | pass: same                        |
| Worker: `CLIENT KILL` while it starts up (1–2 ms after `new Worker`) | **fail**: hangs for good, `running` but never fetches (5 of 6 runs)                     | pass (every run)                  |
| Worker: Redis restart, 1.5 s and 12 s down (210 jobs)                | pass: resumed about 1.1 s after Redis was back                                          | pass: resumed after 0.2–0.5 s     |
| Stalled job (worker process `SIGKILL`ed mid-job)                     | pass: `stalled`, then completed by another worker                                       | pass                              |
| QueueEvents after a dropped connection                               | **degraded**: no events for 5 s; events in that gap are lost if none had arrived before | pass: back within about 70–250 ms |
| Queue / FlowProducer: drop during startup                            | pass: one flow `add()` rejected `Connection closed` (retryable), never hangs            | pass                              |
| FlowProducer parent and children, `getChildrenValues()`              | pass                                                                                    | pass                              |
| Job schedulers, `every` and `pattern`, two instances                 | pass: one scheduler each, every tick ran once                                           | pass                              |
| `close()` with active jobs, and `close(true)`                        | pass: waits for them, or returns at once leaving them active                            | pass                              |
| Sandboxed: child process and worker threads, `.ts` file              | pass                                                                                    | pass                              |

- **Defaults.** Queues and flow producers use Bun's client. Workers (including the `@Scheduled` worker) and QueueEvents use ioredis. `forRoot({ client: 'bun' | 'ioredis' })` sets one driver for a whole config, and `registerQueue({ client })`, `@Processor(q, { client })` and `@QueueEventsListener(q, { client })` override it per component.
- **Why ioredis is a dependency** (not an optional peer): two of the four components need it by default, so an optional peer would make the defaults fail on a fresh install. It is pure JS. Apps that set `client: 'bun'` everywhere never open an ioredis connection.
- **Bun client caveats** (with `client: 'bun'`). A worker can hang if its connection drops while it starts. QueueEvents go blind for 5 s after every disconnect: Bun rejects the pending `XREAD`, and BullMQ waits 5 s before reading again. `idleTimeout` can't be set, because Bun never reconnects after it fires and BullMQ's blocking reads would stop. Cluster and Sentinel aren't supported by Bun's client.

## Microservices

`bunavel/microservices` has eight transports: TCP on `Bun.listen` / `Bun.connect`, Redis on Bun's `RedisClient`, NATS on `@nats-io/transport-node`, RabbitMQ on amqplib and amqp-connection-manager, Kafka on `@platformatic/kafka`, MQTT on bunavel's own client (or `mqtt`), gRPC on `@grpc/grpc-js`, and an in-process transport (bunavel's own) for tests and modular monoliths. Import it once for its side effects: `Bunavel.createMicroservice()` and `app.connectMicroservice()` live on the HTTP app and throw an error naming that import until it's loaded. Servers and clients speak bunavel's own wire format by default; with `wire: 'nest'` they speak the format of `@nestjs/microservices` (its packets, TCP framing, pattern strings, Kafka headers and error replies), so services built with it and bunavel ones call each other over TCP, Redis, NATS, RabbitMQ, Kafka, MQTT and gRPC (`test/microservices-interop.test.ts` and `test/microservices-interop-grpc.test.ts` check both directions against a reference implementation). See **Wire format** below.

```ts
@Controller()
class Math {
  @MessagePattern({ cmd: 'sum' }) // request–response
  sum(data: number[], ctx: TcpContext, rpc: RpcContext) {
    return data.reduce((a, b) => a + b, 0); // a value, a Promise, or an async iterable (streamed)
  }

  @MessagePattern('order.create', { schema: CreateOrder }) // validated and parsed, like a body
  create(order: z.infer<typeof CreateOrder>) {}

  @EventPattern('user.created') // fire-and-forget; every handler of the pattern runs
  async onUser(user: User) {}
}

// A standalone microservice:
const app = await Bunavel.createMicroservice(AppModule, {
  transport: Transport.TCP, // or Transport.REDIS, options: { url } or { connection: 'default' }
  options: { host: '0.0.0.0', port: 3001 },
});
app.useGlobalGuards(AuthGuard).useGlobalFilters(RpcErrors);
app.enableShutdownHooks();
await app.listen();

// Or a hybrid: HTTP and microservices in one app. listen() doesn't start them; startAllMicroservices() does.
const http = await Bunavel.create(AppModule);
http.connectMicroservice({
  transport: Transport.TCP,
  options: { port: 3001 },
  inheritAppConfig: true,
});
await http.startAllMicroservices();
await http.listen({ port: 3000 });

// A client:
@Module({
  imports: [
    ClientsModule.register([{ name: 'MATH', transport: Transport.TCP, options: { port: 3001 } }]),
  ],
})
class GatewayModule {}

class Gateway {
  private readonly math = injectClient('MATH'); // or inject(ClientsModule.token('MATH'))

  async total(values: number[]) {
    const sum = await this.math.send<number>({ cmd: 'sum' }, values, { timeout: 2000 });
    for await (const row of this.math.send('report.rows', { since })) render(row); // a streamed reply
    await this.math.emit('user.created', user); // resolves once the connection takes it
  }
}
```

**Transport entries.** The main entry has TCP and in-process. Every other transport has an entry of its own, which registers it when imported, so a bundle or an executable carries only the transports, and the optional peers, that the app imports:

```ts
import { Transport } from 'bunavel/microservices';
import 'bunavel/microservices/kafka'; // once, before the module that creates the microservice, a client or a microserviceCheck()
```

| Entry                         | Registers         | Also exports                                                             |
| ----------------------------- | ----------------- | ------------------------------------------------------------------------ |
| `bunavel/microservices/redis` | `Transport.REDIS` | `RedisServerTransport`, `RedisClientTransport`, `RedisStreams*Transport` |
| `bunavel/microservices/nats`  | `Transport.NATS`  | `NatsServerTransport`, `NatsClientTransport`                             |
| `bunavel/microservices/rmq`   | `Transport.RMQ`   | `RmqServerTransport`, `RmqClientTransport`                               |
| `bunavel/microservices/kafka` | `Transport.KAFKA` | `KafkaServerTransport`, `KafkaClientTransport`                           |
| `bunavel/microservices/mqtt`  | `Transport.MQTT`  | `MqttServerTransport`, `MqttClientTransport`                             |
| `bunavel/microservices/grpc`  | `Transport.GRPC`  | `GrpcServerTransport`, `GrpcClientTransport`, `ClientGrpc`               |
| `bunavel/microservices/all`   | all of the above  | all of the above                                                         |

(`@bunavel/microservices/<name>` works the same.) Everything else stays in the main entry: `Transport`, the decorators (`@GrpcMethod` too), the contexts, `NatsRecordBuilder` and the other record builders, `KafkaRetriableException`, `ClientsModule` and every options type. A transport used without its entry fails when the microservice or client is created, naming the import to add. Each optional peer used to be reachable from the main entry, so `bun build --compile` bundled all of them: the TCP microservice of the AOT probe built to 135.8 MB with `--compile` (1008 modules) and 81.4 MB with `--aot`, with 11 build warnings from peers it never used. Now it builds to 132.2 MB and 63.1 MB (241 modules), with no warnings (Bun 1.4.6-canary.1, Apple M2 Max). `test/microservices-entries.test.ts` checks what each entry bundles.

Upgrading: an app on Redis, NATS, RabbitMQ, Kafka, MQTT or gRPC adds the import of its transport's entry, or `import 'bunavel/microservices/all'` to keep everything as before. Code that imported a transport class (`KafkaServerTransport`, `ClientGrpc` as a value...) from `bunavel/microservices` imports it from that entry; `ClientGrpc` is still exported as a type from the main entry.

- **Handlers.** `@MessagePattern(pattern | patterns, { schema?, transport?, extras? })` and `@EventPattern(...)` go on controller methods or singleton providers. Patterns are strings, numbers or objects. An object pattern matches by its keys sorted, so `{ role, cmd }` and `{ cmd, role }` are the same; the route string is the one `@nestjs/microservices` builds, so patterns match across the wire. Limits apply: past 5 levels, 20 keys in an object, 100 keys in all, 256-character keys or 4096-character values, that part of the route becomes a marker such as `[TOO_MANY_KEYS]`, which no handler matches, and a handler decorated with such a pattern throws. There are no parameter decorators with standard decorators, so instead of `@Payload()` and `@Ctx()` a handler gets `(data, transportContext, rpcContext)`: `TcpContext` (`getSocketRef()`, `getPattern()`), `RedisContext` (`getChannel()`), `NatsContext` (`getSubject()`, `getHeaders()`) or `RmqContext`, then the `RpcContext` that guards, interceptors and filters see (`data`, `pattern`, `kind`, `user`, `state`, `route.metadata`). An event with no `@EventPattern` handler runs the pattern's `@MessagePattern` handler. Two message handlers for one pattern fail at startup.
- **Guards, pipes, interceptors, filters.** `@UseGuards`, `@UseInterceptors`, `@UseFilters`, `@Catch` and `@SetMetadata` from `bunavel` work on message handlers, class and method level, plus the microservice's `useGlobal*()`. Type an enhancer `CanActivate<RpcContext>` (or `CanActivate<Context | RpcContext>` for one that serves both). Annotate the context of an inline enhancer on a `@MessagePattern` handler (`@UseGuards({ canActivate: (ctx: RpcContext) => ... })`): unannotated, it's typed as the HTTP `Context` but receives an `RpcContext`. A guard returning false replies `{ status: 'error', message: 'Forbidden resource' }`. `schema` takes any Standard Schema (zod, valibot...); a failure replies `RpcValidationException`'s `{ status: 'error', message: 'Validation failed', issues }`. Request-scoped controllers and providers get one instance per message. A hybrid app's global enhancers apply to its microservices only with `inheritAppConfig: true`.
- **Errors.** `throw new RpcException({ code: 42 })` replies that object, `new RpcException('nope')` replies `{ status: 'error', message: 'nope' }`, and anything else replies `{ status: 'error', message: 'Internal server error' }` and goes to `app.onUnhandledError(error, ctx)` (logged by default). An `HttpException` thrown by a service shared with HTTP replies its body with `status: 'error'` and its `statusCode` (`{ status: 'error', statusCode: 404, message }`), rather than hiding it as Internal server error. A filter's return value is sent as the reply; a filter that throws sends that error. A failing event handler is logged.
- **Clients.** `ClientsModule.register([...])` and `registerAsync([{ name, imports?, inject?, useFactory }], { isGlobal? })` provide a `ClientProxy` per name, closed on shutdown. `createClient(options)` makes one outside DI. There's no RxJS: `send()` returns a `ReplyStream` that is both a PromiseLike and an AsyncIterable. Awaiting it resolves to the reply (to the last value, for a streamed reply); iterating it yields every value. It's cold like an Observable (nothing is sent until you await or iterate it), and it's sent once, so it can be awaited again but not also iterated. `timeout` (client default 30s, per call in `send()`'s options) rejects with `RpcTimeoutError` and counts again after each streamed value; an `AbortSignal` cancels. Errors the service sent reject as `RpcException` (`getError()` is what it sent).
- **Streamed replies.** A handler streams by returning an async iterable (an `async *` method) or anything with `subscribe()` (an RxJS Observable or any object shaped like one; RxJS isn't a dependency): each item or emission is a reply, then the end. Iterating a reply paces it over TCP, in-process, Redis, NATS and RabbitMQ, and over Kafka on the native wire. The request asks for 1024 items (`send(p, data, { credit })` changes it per call; `0` doesn't pace), the server pulls an item from its source only while it has credit, and the client grants more as the loop reads half of them. So a slow consumer holds the server's generator back instead of queueing without bound, and the timeout doesn't run while the server waits for the consumer. Grants are totals, not increments, and a client waiting on a stream that went quiet sends its last one again (after 1 s, then backing off), so a lost control message doesn't stall it. Breaking out of the loop, a timeout or an abort cancels: the server stops its source (`return()`, so a generator's `finally` runs; `unsubscribe()` on an Observable, at once even while it waits for an emission) and sends nothing more. A request given up before its first item still listens for 30 s and cancels a server that starts streaming late. The server also stops a stream when its connection closes (TCP, in-process), when no credit came for `streamCreditTimeout` (a server option, 5 minutes; the client gets an error), and on shutdown (the client gets "The remote service is shutting down"; `close()` waits up to a second for those streams to finish). An async generator stuck on an `await` takes its `return()` only once that settles. The control messages go on the request's connection (TCP, in-process), or to an address the server gives in its first reply: a subject of its own (NATS), a server-named exclusive queue (RabbitMQ), a channel of its own (Redis), the control topic keyed by its id (Kafka, `controlTopic` below). The client answers that first reply at once; until its answer arrives the server holds the stream back only for its first credit, then waits at most a second before going on unpaced. So a broker that refuses the control channel (a subscribe or publish permission) leaves streams unpaced rather than stuck, and a server whose control subscription is refused still starts. A server that doesn't pace (another implementation) never sends that first reply marker, so the client sends it nothing and reads its stream as before. On Redis, where every server subscribed answers a request, the first to answer is paced and the others are told to stop. Awaited replies aren't paced: only the last value is kept anyway. Over gRPC a stream is paced by HTTP/2's own flow control, and a cancelled call stops it (its `AbortSignal` too). On the 'nest' wire (or with `controlTopic: false`) Kafka streams aren't paced or cancelled: the server has no control topic to be told on. MQTT streams aren't paced or cancelled either (yet). An Observable can't be paused: what it emits ahead of a paced client is queued on the server, with a warning past 10,000 items.
- **Wire format.** Every transport but gRPC and in-process (no wire of their own) takes `wire` beside `transport`, on servers and clients: `'native'` (the default) or `'nest'`.
  - **To talk to `@nestjs/microservices`, add `wire: 'nest'`** to the bunavel clients that call its services and the bunavel servers its clients call. That wire is byte for byte the one `@nestjs/microservices` speaks, and works as before.
  - **The native wire** marks what it sends, so a peer on another wire or codec is told apart instead of misread: TCP opens each connection with a preamble (`\0BNV` and a version) and a hello, then sends frames headed by their kind and their length in bytes (`maxBufferSize` counts bytes too); NATS and RabbitMQ put `bv: 1` in the envelope with JSON, and with another codec add a `bv-wire` header and the codec's content type (replies in JSON go unmarked: a client of either wire reads them); Kafka adds the same headers, and record values are the codec's encoding, so `42`, `true` and `"[1]"` come back exactly, while a Buffer or Uint8Array value goes as its own bytes, marked `bv-wire` and `bv-bytes: 1` instead of the codec's content type, and comes back as a Buffer, its `content-type` header the sender's own (`application/octet-stream` if it set none; a `bv-bytes` header forwarded with a codec value is dropped). A native peer from before bytes records refuses one with a content type other than its codec's, logged and committed (a request gets the reason as its error reply); MQTT puts `bv` in the envelope, holding a request's reply topic (`bv: 'b/r/<id>'`) or else `1`. The native wire connects with MQTT 5 unless told, whatever the codec; with a codec other than JSON a request's reply topic then also goes in its Response Topic (the marker keeps it for a server subscribed over 3.1.1, whose broker drops the property), and every message adds Correlation Data, its content type and a `bv-wire` user property. JSON messages carry no MQTT 5 property, on 3.1.1 or 5: the Response Topic measured slower than the envelope on every broker and client tried. Each client gets its replies on a topic of its own, `<replyPrefix>/r/<id>` (`replyPrefix`, default `'b'`; `<id>`, 8 random characters), which servers publish under only; replies go unmarked, so a native request and its reply take about as many bytes as the 'nest' wire's, whose reply topic repeats the pattern. A streamed reply of a native client is paced from its first item; if no credit arrives within a second (a refused control channel), it goes on unpaced, logged once per server.
  - **Native servers answer both wires** on TCP (by the connection's first byte), NATS, RabbitMQ, Kafka (unmarked records, a topic's history included, are read as before) and MQTT, each in its own format: upgrade servers first, then clients. A native client calling a server of the other wire gets an error naming `wire: 'nest'` (TCP: no answer to its hello; MQTT: when no reply came) or, with JSON, simply works (NATS, RabbitMQ). Redis can't tell the wires apart on pub/sub: both sides must agree.
  - **`codec`** (native wire only) encodes the messages: `jsonCodec` by default, or your own `{ name, contentType, binary, encode, decode }` (a text codec encodes to a string, a binary one to bytes; a class with static members works too). Redis carries text and refuses a binary codec. A codec with `wire: 'nest'` is refused when the server or client is built, and so are unknown values (`WireOptionsError`, named by `ClientsModule`).
  - **Redis `streams`** (native wire, opt-in; Redis stays on pub/sub by default): `options: { streams: true | { group, maxLength, maxDeliveries, claimIdle, claimInterval, prefix, block, count } }`. Requests and events go in a stream per pattern, `<prefix>:{<pattern>}:in`, read through a consumer group (default `'bunavel'`): each request is handled by one server of the group, each event by every group, and a request made while every server is down waits for one. Replies come back over pub/sub on a channel of each client's own. An entry is acked once handled (deleted too, with XACKDEL, on Redis 8.2+); a request past its client's timeout is acked without running; an entry left pending past `claimIdle` (60 s: its server died, or an event's handler failed) is taken over by another server, up to `maxDeliveries` (5) (a server passes over pending entries every `claimInterval`, 30 s, and `claimInterval` × 1.2 must stay below `claimIdle`), then moved to `<prefix>:{<pattern>}:dead`. Servers need XCLAIM in their Redis user's ACL (the one stream command whose refusal is tolerated; the pass also uses XPENDING, XRANGE, XADD, XACK and XINFO): it takes over pending entries, moves them to the dead stream, and keeps long handlers' entries from being taken over; refused, a pass warns (at most once a minute per stream and kind) and goes on, but pending entries are then never run again or moved to the dead stream. A client checks before a pattern's first request that one group reads it. Not with `wildcards`, and not on Redis Cluster (Bun's client doesn't support it): both are refused.
  - **Kafka `controlTopic`** (native wire): native clients send credit and cancels of streamed replies to this topic, keyed by server (default `'bunavel.control'`; servers create it if they may, and each reads it in a group of its own, deleted on close). `controlTopic: false` leaves Kafka streams unpaced.
- **TCP.** The client connects on first use (or `connect()` at boot), keeps one connection, matches replies by id, and after the connection drops fails every request in flight with `RpcConnectionError` and reconnects on the next one. `connectTimeout` (10s) bounds a connect, and `emit()` rejects with `RpcConnectionError` if the connection drops before the event was sent. `close()` waits at most a second for queued writes. Small writes are batched per tick, and a frame of 16 KiB or more written while nothing else waits goes out at once. What the socket doesn't take is queued until it drains. Once more than 256 KiB is queued for a peer, the server stops reading that connection and dispatching its requests, and streamed replies wait until the peer catches up. A peer whose queue passes `maxSendBuffer` (128 MiB; `0` turns it off) is dropped, and so is one that takes no bytes at all from a backlogged queue for `writeStallTimeout` (30s; `0` turns it off); a slow reader that keeps taking some is never dropped. Frame lengths count UTF-16 code units, as `@nestjs/microservices` counts them, so multi-byte text interoperates. A frame over `maxBufferSize` (16 MiB), a bad length header or invalid JSON closes that connection only and is logged. So does a frame left incomplete for `incompleteMessageTimeout` (30s) or still arriving after `messageReceiveTimeout` (5 min). `maxConnections` caps open connections; connections past it are closed on arrival. A reply JSON can't encode (a BigInt, a cycle) is logged and answered with Internal server error. `tls` takes Bun's TLS options: a server needs `{ key, cert }`, and `tls: true` is refused. A client may pass `true` for the system CAs, or `{ ca }`.
- **Redis.** A request is published on the pattern's channel and the reply on `<pattern>.reply`. Each client subscribes to a reply channel once, before its first request on it. `connection: 'default'` reuses a `RedisModule` connection (its pub/sub subscriber), or pass `url` / Bun `RedisClient` options. `connect()`, `connected` and `microserviceCheck()` reflect the real Redis connection. `close()` on a borrowed connection unsubscribes its reply channels. When a client's own connection reconnects, requests Redis had already taken fail with `RpcConnectionError`, since their replies may have been missed. Requests made while Redis was down are sent after the reconnect and answered as usual, so a caller that retries on failure doesn't run them twice. With `wildcards: true` a server subscribes to each pattern as a Redis glob (PSUBSCRIBE: `*`, `?`, `[a-z]`, `\` to escape), so `@MessagePattern('users.*')` answers a request sent to `users.created` and `@EventPattern('audit.*')` gets `audit.login`. A route with one of those characters in it is a glob, so it doesn't match its own name literally (`orders[eu]` is `orderse` or `ordersu`). `RedisContext.getChannel()` names the channel a message came on, and replies go to `<channel>.reply`. Redis delivers a message once per pattern it matches, and the server routes each the same way: a request is answered once, by the channel's own message handler if it has one, else by the first matching message-handler pattern in the order the handlers are declared (else the first matching pattern answers that no handler takes it); every matching event-only pattern gets the request as an event, and an event runs every matching event handler once. The server skips its own replies that a pattern also matches, and any packet without a pattern through a pattern ending in `.reply`. `maxWildcardChannelLength` (1024) drops a request on a longer channel, since the sender picks the channel and every reply goes to a copy of it; `0` lifts the limit, which lets any client make the server publish on channels as long as it likes. Bun's Redis client sends PSUBSCRIBE but can't deliver the messages it brings, so a wildcard server reads them on a connection of its own: `url` (or host/port) in any form Bun takes (`redis://`, `valkey://`, `rediss://`/`valkeys://`/`redis+tls://` for TLS, `redis+unix:///path`, or a bare `host:port`; or `tls`), not `connection`. Every command on it, the handshake included, must be answered within `connectionTimeout` (10 s) or the connection is dropped, a quiet connection is PINGed, and after a drop it reconnects with backoff and subscribes its patterns again. A message over `maxBufferSize` (16 MiB, counted as Redis frames it, with its pattern and channel) is skipped, with a warning once per channel, and the connection kept. Two limits: a range with a multi-byte character (`[a-é]`) matches differently on different Redis builds (C `char` is signed on some), so for a channel such a range may or may not take, every message-handler pattern Redis delivers through answers and the duplicate check keeps the first answer; and a connect still pending when the server closes (an unreachable host) keeps the process alive until the operating system gives it up, since a pending `Bun.connect` can't be cancelled.
- **NATS.** Install the official client, `bun add @nats-io/transport-node` (v3; it runs on Bun over `node:net` / `node:tls`). It's an optional peer, loaded only when the transport starts, and a missing install is an error saying so. Options are nats.js' `connect()` options, passed through (`servers`, default `NATS_URL` or `nats://localhost:4222`, `user` / `pass`, `token`, `authenticator`, `tls`, `maxReconnectAttempts`...), plus `queue` and `headers`. Each pattern is a subject, so `@MessagePattern('time.us.*')` works and its `NatsContext.getSubject()` names the subject a message came on. NATS delivers a message to every subscription it matches, so overlapping wildcards (`t.*` and `t.>`) both handle it. Without a queue group, a request on a subject with a message handler of its own is answered by that handler alone, and a request on a subject with only an `@EventPattern` runs that event while the matching wildcard message handler answers. `queue: 'workers'` puts every subscription of a server in that queue group, so the servers sharing it split the messages, each delivered to one of them. On the wire it's the `@nestjs/microservices` format. A request is published on the pattern's subject with a reply subject of its own, and every reply packet comes back there, several for a stream. Reply subjects are `<inboxPrefix>.<random>.<id>` under one wildcard subscription per client, so a client needs permission to subscribe to `<inboxPrefix>.>` (`<inboxPrefix>.*` isn't enough). If that subscription is refused, requests fail with `RpcConnectionError` and the next use connects again. An event is a plain publish, and by default `emit()` doesn't wait for the server: it resolves once the event is handed to the connection, so an event can be lost unnoticed if the connection or the server fails before it arrives (a flush still comes every 1 MiB or so, so a flood can't outgrow memory). `confirm: true` on a client makes `emit()` wait for the server's acknowledgement of a flush, shared by the events published together; core NATS keeps no copy, so even then a subscriber isn't guaranteed to get it. A request no server subscribes to fails at once with `RpcConnectionError` (the server's "no responders" answer, with the text "Empty response") rather than timing out. `headers` sets headers on every message a client sends. Send a `NatsRecord` (`new NatsRecordBuilder(data).setHeaders({ 'x-version': '2' }).build()`) as the data for headers on one message; its headers win. A handler can return one to put headers on its reply. `ctx.getHeaders()` returns nats.js' `MsgHdrs`. A message another system published (no `pattern` or `data`) reaches the subject's handler as an event with the whole message as its data. nats.js buffers publishes without limit, so once about 1 MiB of replies went out since the last flush, the next reply waits for a flush: a streamed reply goes at the pace of the connection. nats.js reconnects by itself and resubscribes, but drops what is published while it's disconnected. The client holds requests and events made during an outage in one queue, in order, and publishes them after the reconnect. It holds at most `maxHeld` (10,000); more fail with `RpcConnectionError`, and so does an event still held after `holdTimeout` (30s). Requests published before the drop fail with `RpcConnectionError`. During an outage `connected` is false and `connect()` and `microserviceCheck()` fail. A server reconnects forever unless you set `maxReconnectAttempts` (one that gave up would stay up but receive nothing). Replies a server sends while it is disconnected are lost, and their callers time out. A reply over the server's `max_payload` is logged and answered with Internal server error. On shutdown a server drains its subscriptions. Requests NATS already routed to it are handled, not dropped, so a queue group member can leave without losing any. Requests after that get no responder, and it waits for handlers in flight, then `drain()`s the connection. There are no `gracefulShutdown` / `gracePeriod` options, because every transport always drains for up to `drainTimeout`. `serializer` / `deserializer` and per-handler queue groups (`@MessagePattern(p, { queue })`) aren't supported.
- **RabbitMQ.** `Transport.RMQ` runs on amqplib and amqp-connection-manager. They are optional peers, loaded the first time a server or client connects: `bun add amqplib amqp-connection-manager` (a clear error names the one missing). The options: `urls` (default `RMQ_URL`, else `amqp://localhost`), `queue`, `queueOptions`, `noAck` (default `true`), `prefetchCount`, `isGlobalPrefetchCount`, `nackOnInternalError`, `persistent`, `headers`, `replyQueue`, `noAssert`, `exchange`, `exchangeType`, `exchangeArguments`, `routingKey`, `wildcards`, `consumerTag`, `maxMessageSize` (16 MiB), `maxConnectionAttempts` and `socketOptions` (heartbeat, reconnect delay, `connectionOptions` for TLS). A client also takes `connectTimeout` (10s). The frames amqplib writes in one pass of its muxer go out as one socket write, which cuts the CPU each message costs on Bun; a connection whose amqplib internals differ from those expected is left as it is, and `batchWrites: false` turns batching off. The packets are those of `@nestjs/microservices`: a request carries `replyTo` (RabbitMQ's direct reply-to, `amq.rabbitmq.reply-to`) and a `correlationId`, and the server replies to that queue with that id, one message per value, so streamed replies work in both directions. Handlers get an `RmqContext` (`getMessage()`, `getChannelRef()`, `getPattern()`, `getMetadata()` for string headers). `RmqRecordBuilder` sets per-message options (`priority`, `headers`, `expiration`...) on a request, an event or a reply. Every message goes through publisher confirms by default; `confirm: false` turns them off, so a server's replies and a client's events and requests resolve once amqplib takes them, which is faster but can lose a message unnoticed if the connection or the broker fails before it arrives (a request in flight then fails with `RpcConnectionError` or times out, and a full channel buffer still holds publishing back).

  ```ts
  const app = await Bunavel.createMicroservice(AppModule, {
    transport: Transport.RMQ,
    options: { urls: ['amqp://localhost:5672'], queue: 'orders', queueOptions: { durable: true }, noAck: false, prefetchCount: 10 },
  });

  @MessagePattern('order.create')
  async create(order: Order, ctx: RmqContext) {
    const saved = await this.orders.save(order);
    ctx.ack(); // or ctx.getChannelRef().ack(ctx.getMessage())
    return saved;
  }

  ClientsModule.register([{ name: 'ORDERS', transport: Transport.RMQ, options: { urls, queue: 'orders', persistent: true } }]);
  await orders.send('order.create', new RmqRecordBuilder(order).setOptions({ priority: 5 }).build());
  ```

  - **Acknowledgements.** With the default `noAck: true` the broker forgets a message once it is delivered. With `noAck: false` you acknowledge each message: `ctx.ack()` / `ctx.nack({ requeue? })` (once only; they return false when the message was settled already, its channel has closed, or the server consumes with `noAck: true`). `ctx.nack()` dead-letters by default: a requeued message is delivered again at once, so a message that always fails would loop. To retry once, requeue only a first delivery, `ctx.nack({ requeue: !ctx.getMessage().fields.redelivered })`, and give the queue a dead-letter exchange (`queueOptions: { deadLetterExchange: '', deadLetterRoutingKey: 'orders.dead' }`) for the rest, or amqplib's own `ack` on `getChannelRef()`. A handler that throws leaves its message unacknowledged: it holds a `prefetchCount` slot until the channel closes, and the broker then delivers it again. With `nackOnInternalError: true`, a handler that fails with anything but an `RpcException` (an Internal server error) has its message nacked without requeue, so the queue's dead-letter exchange gets it. A message no handler takes is nacked without requeue (and a request still gets the no-handler error). So is one refused before its handler runs, by a guard, a failed `schema` or an interceptor, even when a filter answers it: no handler is there to ack it, and left unacknowledged a few such messages would stall a consumer at its `prefetchCount`. An interceptor that answers without calling the handler (a cache hit, a fallback after a caught error) isn't a refusal: ack in the interceptor through the message's `RmqContext`, `ctx.getContext().ack()`, or the message keeps its prefetch slot. A backlog waiting at startup or after a reconnect is handled as it arrives, not requeued. A message is never settled twice: that would make the broker close the channel. `prefetchCount` bounds the unacknowledged messages a server holds, and so its handlers in flight, when you ack as a handler finishes. It has no effect with `noAck: true`, as in RabbitMQ.
  - **Durability.** Declare the queue `durable` (the default in amqplib) and send with `persistent: true` (client option, or per message with `RmqRecordBuilder`), and messages wait in the queue across a server or broker restart. RabbitMQ 4 refuses non-durable shared queues (`durable: false` without `exclusive`), and the broker then closes the connection: `listen()` reports the broker's reason. Several servers on one queue compete for its messages; each message goes to one of them.
  - **Reconnects.** amqp-connection-manager reconnects on its own (`socketOptions.reconnectTimeInSeconds`, default 5s), and the server sets its queue, bindings, prefetch and consumer up again; messages left unacknowledged on the lost channel are delivered again (at least once: make handlers idempotent). A direct reply-to reply only reaches the channel that sent the request, so a client fails its requests in flight with `RpcConnectionError` when the connection drops, and while it is down `send()`, `emit()` and `connect()` reject at once. `connected` and `microserviceCheck()` reflect the broker connection. `listen()` waits for the broker until `maxConnectionAttempts` (default forever); `connect()` gives up after each URL failed once or `connectTimeout`.
  - **Draining.** Draining cancels the consumer first, so the broker sends nothing more. A delivery already on its way when it does is requeued (with `noAck: false`) rather than answered "shutting down", so another server takes it. Handlers in flight then finish, ack and reply before the channel closes; whatever is still unacknowledged after `drainTimeout` is delivered again by the broker, and a late `ctx.ack()` returns false instead of throwing.
  - **Wildcards and exchanges.** `wildcards: true` routes through a topic exchange named after the queue (or `exchange`): the server binds the queue once per pattern and the client publishes with the pattern as routing key, so `@EventPattern('orders.*')` and `@MessagePattern('audit.#')` work, and a message whose routing key names another handler than its pattern is dropped. `exchangeType: 'fanout'` publishes to the exchange, which every bound queue receives; `exchange` with `routingKey` binds the queue to an exchange of your own.

- **Kafka.** `Transport.KAFKA` runs on `@platformatic/kafka`, a pure-JavaScript client. It's an optional peer, loaded the first time a server or client connects: `bun add @platformatic/kafka` (a clear error says so if it's missing). A handler's pattern is its topic. A request carries the headers `kafka_correlationId`, `kafka_replyTopic` (`<pattern>.reply`) and `kafka_replyPartition`, and each reply value goes to that topic and partition with the same correlation id. The last reply also carries `kafka_nest-is-disposed`; an error reply carries `kafka_nest-err`; and a record that only ends a stream carries `kafka_nest-no-response`. A record without the request headers, or one on an `@EventPattern` topic, is an event. On the native wire a value is the codec's encoding (JSON by default), so it comes back exactly as it was sent. With `wire: 'nest'` values are encoded like this: objects and arrays as JSON, strings as they are, and other values as their text (so a handler returning `42` replies `"42"`). Data shaped like `{ key?, value?, headers?, partition?, timestamp? }`, with a key or a value and no other fields, is sent as that record. On the way in, a value (and the key, and each header) that reads as a JSON object or array is parsed (a header sent several times is joined with commas), a value starting with a zero byte stays a `Buffer`, and anything else stays text. Records over `parser.maxMessageSize` (16 MiB) are skipped. Handlers get a `KafkaContext`: `getMessage()` (`key`, `value`, `headers`, and `offset`/`timestamp` as strings), `getPartition()`, `getTopic()`, `getConsumer()`, `getProducer()` (platformatic's), `getHeartbeat()` (a no-op: platformatic heartbeats on its own), `getMetadata()` (text headers), and `commit()`.

  ```ts
  const app = await Bunavel.createMicroservice(AppModule, {
    transport: Transport.KAFKA,
    options: { client: { brokers: ['localhost:9092'], clientId: 'orders' }, consumer: { groupId: 'orders' } },
  });

  @EventPattern('orders.created')
  async created(order: Order, ctx: KafkaContext) {
    await this.ledger.record(order, ctx.getMessage().offset);
  }

  ClientsModule.register([
    { name: 'ORDERS', transport: Transport.KAFKA, options: { client: { brokers }, consumer: { groupId: 'api' }, subscribeToResponseOf: ['orders.get'] } },
  ]);
  ```

  - **Commits.** The server consumes with auto-commit off and commits each record's offset once its handlers, and their replies, are done. It is at-least-once: a record whose commit hadn't happened when its server crashed or lost the partition is delivered again, so make handlers idempotent. A request whose handler fails gets an error reply and is committed. A request's reply is published without the partition's next record waiting for it to land, up to `run.repliesInFlight` replies per partition (default 64); commits stay in offset order, so a record is only committed once its reply and every record before it are. A reply that can't be published is published again after a backoff (its handler doesn't run again; past `run.maxRetries` it is logged and given up), and no later record of its partition is committed until it lands. With `run.repliesInFlight: 1`, each record waits for its reply, and one whose reply can't be published isn't committed and runs again; a partition then handles one request per broker round trip. A record that can't be answered (an invalid correlation id, a reply topic that isn't a valid topic name, or one this server reads) is logged and committed. `run.autoCommit: false` leaves committing to you, through `ctx.commit()`. Offsets only move forward.
  - **Retries.** An event whose handler fails isn't committed. It runs again in place after a backoff (`client.retry.initialRetryTime`, 300 ms, doubling up to `maxRetryTime`, 30 s), each retry logged as a warning with its topic, partition, offset, attempt and error, and later records of its partition wait behind it. Other partitions go on: a partition in backoff holds no concurrency slot and doesn't count toward `maxBufferedMessages` (past that many queued records it drops the rest and reads them again once it moves on). Throw `KafkaRetriableException` for a transient failure. In a request handler, before the first reply value, it sends no reply and the record runs again (the retry answers). After the first value, it replies as an error. In an event handler, it retries like any failure. By default a record retries without limit, and that includes an event a guard or a failed `schema` refuses: it will never pass, so its partition stops until you deploy a fix. Set `run.maxRetries` to give up after that many retries: the event goes to `run.deadLetterTopic` (its key, value and headers, plus `kafka_dlt-original-topic`, `-original-partition`, `-original-offset`, `kafka_dlt-error` and `kafka_dlt-attempts`) or, without one, is logged as an error and skipped; a held-back request gets its error as the reply. Either way the record is committed. If publishing to the dead-letter topic fails, the record isn't committed and its handler runs again on the next retry.
  - **Ordering and backpressure.** The records of one partition run one at a time, in offset order. Partitions run concurrently, up to `run.partitionsConsumedConcurrently` (default: all of them). Once `maxBufferedMessages` records (1024) are queued or in flight, fetching pauses through the consumer stream's own backpressure, and resumes when half are done. Memory is bounded by those records plus one fetch already on its way, at most `consumer.maxBytes` (default 4 MiB here). That bounds bytes, not records: a fetch of tiny records can hold many of them. All partitions share one consumer stream, so while it is paused, records of a slow partition already fetched can hold up the others.
  - **Groups and rebalances.** A server joins `<consumer.groupId><postfixId>` (default `bunavel-group-server`) as `<client.clientId><postfixId>` (default `bunavel-consumer-server`); a client uses the `-client` postfix. Servers in one group share the partitions, so each record is handled by one of them. On a rebalance, a server drops what it had queued or already fetched for partitions it lost (their new owner reads them from the last commit), and doesn't commit a record of a lost partition that was still running. A record fetched again for a partition it kept isn't run twice. Without `subscribe.fromBeginning`, a partition that moves before anything on it was committed starts at the log end on its new owner, so records that came in since the group first read that partition are skipped; that is what reading from the latest offset means for any Kafka consumer. Use `fromBeginning: true` where that matters. Members running another Kafka client library can't join the same group, because their group protocols differ: `listen()` and `connect()` then fail with an error saying so. Use separate groups, which interoperate through the topics.
  - **Clients.** A client subscribes to the reply topics of `subscribeToResponseOf` when it connects. A pattern not listed is subscribed on its first `send()`, which waits for the group to rebalance. Its replies come to the lowest partition of the reply topic it is assigned. Its assigner gives every member a partition of every reply topic when there are enough, and keeps each member's reply partition across rebalances, so a client joining or leaving the group doesn't fail the requests others are waiting on. A request made while the group rebalances waits for the new assignment. If a rebalance still takes a reply partition away (its member was gone too long), the requests waiting on it fail with `RpcConnectionError`. A reply partition the group never committed on is moved to its end before the first request, so a new client group doesn't read the topic's old replies. If a client gets no partition of a reply topic, `send()` fails with "The client consumer did not subscribe to the corresponding reply topic". `producerOnlyMode: true` has no consumer: `emit()` only. `emit()` removes any reply headers from the record. `connect()` rejects with `RpcConnectionError` when no broker answers, which is what `microserviceCheck()` reports. `microservicePublisher()` emits through the producer.
  - **Draining and reconnects.** Draining pauses fetching and drops queued records that haven't started (uncommitted, so they are delivered again). Records in flight finish, reply and commit, and the server waits for their replies and commits before it leaves the group. A record still running at `drainTimeout` isn't committed. A server that finds no broker at startup keeps trying, with a warning per attempt and a growing wait (`client.retry`); `close()` stops it at once, and `startupTimeout` (ms) makes `listen()` reject once it runs out. Once connected, it retries broker connections without limit, and opens a new consumer stream if one fails, reading again from the committed offsets (a partition with none yet goes on where this server was, not at its fallback).
  - **Options.** Brokers default to `KAFKA_BROKERS` (comma-separated), else `localhost:9092`. Each key is honoured as it is, mapped onto platformatic's option of a different name, or ignored with a warning (from servers, through their logger, and from clients, on the console):

    | Option                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Handling                |
    | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
    | `client.brokers`, `clientId`, `postfixId`, `consumer.groupId`, `subscribe.fromBeginning`, `run.autoCommit`, `run.partitionsConsumedConcurrently`, `run.repliesInFlight`, `run.maxRetries`, `run.deadLetterTopic`, `maxBufferedMessages`, `startupTimeout`, `parser.keepBinary`, `parser.maxMessageSize`, `producerOnlyMode`, `subscribeToResponseOf`, `send.acks`, `send.timeout`                                                                                                                                                                                                                            | honoured                |
    | `client.ssl` → `tls`, `client.sasl` (mechanism upper-cased), `client.connectionTimeout` → `connectTimeout`, `client.requestTimeout`, `client.retry` → `retries` / `retryDelay` (a server retries forever unless `retries` is set), `consumer.sessionTimeout` / `rebalanceTimeout` / `heartbeatInterval` / `minBytes` / `maxBytes` / `maxBytesPerPartition`, `consumer.maxWaitTimeInMs` → `maxWaitTime`, `consumer.readUncommitted` → `isolationLevel`, `consumer.rackId` → `clientRack`, `consumer.metadataMaxAge`, `allowAutoTopicCreation` → `autocreateTopics`, `send.compression` (codec number or name) | mapped                  |
    | `consumer.partitionAssigners`, `producer.createPartitioner`, `producer.transactionalId`, `run.autoCommitInterval` / `autoCommitThreshold` / `eachBatchAutoResolve`, `serializer` / `deserializer`                                                                                                                                                                                                                                                                                                                                                                                                            | ignored, with a warning |
    | `client.logLevel`, `logCreator`, `socketFactory`, `enforceRequestTimeout`, `authenticationTimeout`, `reauthenticationThreshold`, `maxInFlightRequests`, `transactionTimeout`                                                                                                                                                                                                                                                                                                                                                                                                                                 | dropped, with a warning |

    Any other key of `client`, `consumer` or `producer` is passed to platformatic as it is, unchecked (`idempotent`, `maxInflights`, `metrics`...): a misspelt one is ignored silently. Producers default to `maxInflights: 16` (platformatic's own is 5), since each request and each reply is a produce request of its own.

- **MQTT.** `Transport.MQTT` runs on bunavel's own MQTT client (`client: 'bunavel'`, the default): MQTT 3.1.1 and 5 over TCP and TLS on `Bun.connect`, with no package to install. `client: 'mqtt.js'` (or `MQTT_CLIENT=mqtt.js`) runs it on the `mqtt` package instead, an optional peer loaded the first time a server or client connects: `bun add mqtt` (a clear error says so if it's missing). Use it for `ws://` and `wss://` URLs and for MQTT 5 enhanced authentication (AUTH): bunavel's client refuses those with an error naming `client: 'mqtt.js'`. Both clients take the same options. Those of mqtt.js that bunavel's client can't honour are refused with that same error rather than ignored: `servers`, SOCKS proxies (`socksProxy`, or `MQTTJS_SOCKS_PROXY` set), Unix sockets, WebSocket options, message stores, `messageIdProvider`, topic aliases on publish, `subscribeBatchSize`, `customHandleAcks`, `reschedulePings: false`, and Node TLS options Bun doesn't take (`pfx`, `minVersion`, `checkServerIdentity`...). As in mqtt.js, `cert` and `key` on an `mqtt://` URL mean TLS, `auth: 'user:pass'` and a URL's `?clientId=` are read, and `clean: false` needs a `clientId`; a `ca` on a plaintext URL is refused, where mqtt.js would ignore it. With `wire: 'nest'` the wire format interoperates with `@nestjs/microservices`' MQTT transport (on the native wire, see **Wire format**: each client's replies come on a topic of its own). A handler's pattern is its topic filter, and an object pattern's topic is its JSON with the keys sorted (`{"cmd":"sum"}`). A request is published on that topic as `{ pattern, data, id }`, and on the 'nest' wire each reply goes to `<topic>/reply` as `{ id, response }`, `{ id, err }`, with `isDisposed: true` on the last one. A message without an id is an event. A message that isn't a packet (no `pattern` and no `data`, from another system) is an event carrying the whole message, and one that isn't JSON is an event carrying its text. On the native wire (the default) a message the server can't read is dropped with a warning: with the JSON codec, one that is neither JSON nor UTF-8 text (a binary payload of another codec looks like that over MQTT 3.1.1, which carries no content type); with another codec, one that is neither its encoding nor JSON, plain text included. So binary payloads other publishers send (protobuf, CBOR...) don't reach an `@EventPattern` handler: give the server a codec that decodes them, so the handler gets the decoded value, or use `wire: 'nest'`, where the handler gets the payload as text (bytes that aren't UTF-8 don't survive that).

  ```ts
  const app = await Bunavel.createMicroservice(AppModule, {
    transport: Transport.MQTT,
    options: { url: 'mqtt://localhost:1883', protocolVersion: 5, subscribeOptions: { qos: 1 } },
  });

  @EventPattern('sensors/+/temperature')
  reading(celsius: number, ctx: MqttContext) {
    const sensor = ctx.getTopic().split('/')[1];
    const tenant = ctx.getMetadata()?.tenant; // MQTT 5 user properties
  }

  ClientsModule.register([{ name: 'SENSORS', transport: Transport.MQTT, options: { url, protocolVersion: 5, userProperties: { tenant: 'acme' } } }]);
  await sensors.emit('sensors/7/temperature', new MqttRecordBuilder(21.5).setQoS(1).setRetain(true).build());
  ```

  - **Wildcards.** `+` matches one level and a final `#` matches the rest, including the parent level (`tree/#` matches `tree`). A topic with a handler of its own goes to that handler; otherwise it goes to the first filter that matches it. A request goes to the first of those that has a message handler, so an `@EventPattern('e/#')` doesn't keep a request on `e/1/get` from its `@MessagePattern('e/+/get')`. A broker sends a message once for each subscription it matches, and the server handles it once. Over MQTT 5, when filters can overlap (a wildcard, or one topic twice), it subscribes to each pattern with a subscription identifier of its own and handles only the copy for the route it chose (when the broker supports identifiers; its CONNACK says). Over MQTT 3.1.1, a request on a topic that several of the server's filters match is handled once per id for a second, because the copies arrive back to back. A topic only one filter matches gets no such check, since ids are only unique per client. Two clients that send the same id to an overlapping topic within that second get one answer, and copies of an event can't be told apart from an event published twice, so an event runs once per matching filter. Use MQTT 5 (the native wire's default) when filters overlap. Handlers get the actual topic from `ctx.getTopic()`. A server never runs its own replies: a `#` filter also matches `<topic>/reply` and the native clients' `<replyPrefix>/r/<id>`, so a message there that carries no pattern (and, on `/reply`, an id) is skipped, unless a handler's filter itself names those topics (ends in `/reply`, or starts with `<replyPrefix>/r/`). `$share/<group>/<filter>` patterns make a shared subscription, so servers in one group split the messages between them.
  - **Records and QoS.** `MqttRecordBuilder(data).setQoS(0 | 1 | 2).setRetain(true).setDup(true).setProperties({ userProperties, contentType, ... }).build()` sends `data` in the packet and the rest as the PUBLISH options, from `send()`, `emit()`, or as a handler's return value (the reply's options). User properties need `protocolVersion: 5`. A client's `userProperties` go on every message it sends, and a record's own values win key by key. A server subscribes with `subscribeOptions` (default `{ qos: 0 }`), and the broker delivers at most that QoS. A handler can subscribe with a QoS of its own: `@MessagePattern('orders/+', { extras: { qos: 1 } })`. `MqttContext` has `getTopic()`, `getPacket()` (the PUBLISH packet: `qos`, `retain`, `properties`) and `getMetadata()` (the user properties that have a single value).
  - **Clients.** A client subscribes to a reply topic before it publishes the first request on it and counts the requests waiting there. Once none is left, the topic stays subscribed for `replyTopicIdleTimeout` ms (30 s by default), so back-to-back requests to one pattern cost one round trip each. After that it is unsubscribed, so patterns built from data (one per device) don't pile up subscriptions. A topic holding `+`, `#` or U+0000, or longer than 65 535 bytes, is refused before anything is published, because the broker would close the shared connection over it. Nobody answers a topic that no server subscribes to, so such a request fails at its `timeout`. `emit()` resolves once the event is written (QoS 0) or acknowledged (QoS 1 and 2).
  - **Reconnects.** The client reconnects by itself every `reconnectPeriod` ms (default 1000) and subscribes again afterwards. Both sides connect with `reconnectOnConnackError: true`, so a broker that refuses a reconnect is retried like one that's down. A server's `listen()` waits for the broker at startup, with a warning per failed attempt, unless `maxConnectionAttempts` limits the attempts, and `close()` stops it. With `reconnectPeriod: 0` nothing reconnects: `listen()` rejects on the first failed attempt, and a server that loses its connection logs an error and receives nothing more. A client's requests and events made while it is disconnected are queued and go out once it is back. Requests stay in order among themselves, and so do events, but not across the two. `close()` rejects whatever is still queued with `RpcConnectionError`. A request already published when the connection dropped fails with `RpcConnectionError`, because its reply may have been lost. A client whose first connection fails rejects with `RpcConnectionError` and tries again on its next use, as does one with `reconnectPeriod: 0` after it loses the connection. Messages published while a server is away are lost unless its session persists (`clean: false`, a fixed `clientId`, and QoS 1 or 2). Over MQTT 5 a session also needs a Session Expiry Interval, or it ends with its connection: with `clean: false` and no `properties.sessionExpiryInterval`, both clients send 0xFFFFFFFF, which means never expires, so the session lasts as it does over 3.1.1, until the broker's own limit (EMQX's default is 2 hours).
  - **Options.** `client` is `'bunavel'` (the default; `MQTT_CLIENT` sets it too) or `'mqtt.js'`. `url` defaults to `MQTT_URL`, else `mqtt://localhost:1883`. Every other key is a `connect()` option as `mqtt` names them, passed through to either client (`protocolVersion`, by default 5 on the native wire and 4 on the 'nest' wire, `clientId`, `protocol`, `host` and `port` when there is no URL, `username` / `password`, `clean`, `keepalive`, `reconnectPeriod`, `connectTimeout`, `will`, TLS keys...). On draining, a server unsubscribes first and then lets handlers in flight reply. `close()` waits up to a second for the broker to acknowledge QoS 1 and 2 messages still in flight, then closes the connection anyway. `(app.transport as MqttServerTransport).unwrap()` (the class comes from `bunavel/microservices/mqtt`) and the client transport's `unwrap()` return the MQTT client (bunavel's, or `mqtt`'s).
  - **Clients compared.** `bench/mqtt-clients.ts` measures both clients side by side, each with a server and a client of its own in one process, alternating in short slices so they share the machine and the broker. Thousands of requests a second, the median of 3 rounds, with a 180-byte payload, run in a container on the brokers' network (OrbStack on an Apple M2 Max, Bun 1.4.5), bunavel / mqtt.js:

    | Broker      | Wire     | Protocol | 1 in flight | 64 in flight |
    | ----------- | -------- | -------- | ----------- | ------------ |
    | Mosquitto 2 | native   | 5        | 14.7 / 15.8 | 133 / 59.7   |
    |             | native   | 3.1.1    | 21.1 / 14.0 | 152 / 65.0   |
    |             | `'nest'` | 5        | 20.4 / 15.4 | 147 / 60.7   |
    |             | `'nest'` | 3.1.1    | 18.1 / 12.8 | 149 / 70.5   |
    | EMQX 6.3    | native   | 5        | 10.3 / 9.2  | 91.4 / 70.8  |
    |             | native   | 3.1.1    | 9.8 / 10.6  | 98.6 / 74.7  |
    |             | `'nest'` | 5        | 13.5 / 10.9 | 94.7 / 73.9  |
    |             | `'nest'` | 3.1.1    | 12.9 / 11.3 | 87.4 / 68.5  |

    With 64 requests in flight bunavel's client serves 2.1 to 2.5 times the requests of mqtt.js on Mosquitto, and 1.2 to 1.3 times on EMQX, whose own work bounds both. With one in flight the broker's round trip dominates and rounds vary widely (Mosquitto's native 5 row spanned 12.9k to 24.7k). On bunavel's client MQTT 5 and 3.1.1 fall within each other's spread across the rounds, which is why the native wire defaults to MQTT 5.

- **gRPC.** `Transport.GRPC` runs on `@grpc/grpc-js` and `@grpc/proto-loader`, which work on Bun through its `node:http2` (Bun.serve's own HTTP/2 can't send the response trailers gRPC needs). They're optional peers, loaded the first time a server listens or a client is used: `bun add @grpc/grpc-js @grpc/proto-loader` (a clear error says so if one is missing). It interoperates with `@nestjs/microservices`' gRPC transport in both directions, since both sides are grpc-js.

  ```ts
  const app = await Bunavel.createMicroservice(AppModule, {
    transport: Transport.GRPC,
    options: {
      url: '0.0.0.0:5000',
      package: 'hero',
      protoPath: join(import.meta.dir, 'hero.proto'),
    },
  });

  @Controller()
  class Heroes {
    @GrpcMethod('HeroService', 'FindOne') // unary
    findOne(req: HeroById, ctx: GrpcContext) {
      const tenant = ctx.getMetadata().get('x-tenant')[0];
      return this.heroes.get(req.id);
    }

    @GrpcMethod('HeroService') // server streaming: rpc List
    async *list(req: Filter) {
      yield* this.heroes.find(req);
    }

    @GrpcStreamMethod('HeroService') // client streaming or bidi: rpc Chat
    async *chat(requests: AsyncIterable<Msg>) {
      for await (const m of requests) yield answer(m);
    }
  }

  ClientsModule.register([
    { name: 'HERO', transport: Transport.GRPC, options: { url, package: 'hero', protoPath } },
  ]);
  const heroes = injectClient<ClientGrpc>('HERO').getService<HeroService>('HeroService');
  const hero = await heroes.findOne({ id: 1 }, metadata); // unary and client streaming: await
  for await (const h of heroes.list({})) render(h); // server streaming and bidi: iterate
  const total = await heroes.sum(numbers()); // request streams: any (async) iterable
  ```

  - **Handlers.** A handler is called with `(request, ctx: GrpcContext)`, not grpc-js' `(data, metadata, call)`: the metadata is `ctx.getMetadata()` and the call is `ctx.getCall()`. `@GrpcMethod(service?, method?)` serves a unary or server-streaming method. The service defaults to the class's name and the method to the method's name, capitalized. `@GrpcStreamMethod` serves a client-streaming or bidirectional method, and its handler gets the requests as an async iterable. `@GrpcStreamCall` hands over grpc-js' call itself, to read and write as a Node stream. For a client-streaming method it answers with what it returns, or through `ctx.getCallback()`. A `(call, callback)` handler ported from elsewhere takes `(call, ctx)` here and calls `ctx.getCallback()`. A handler returns the response, or an async iterable for a streamed one, which is written as the client reads it (backpressure). Observables aren't supported: return an async iterable (or a Promise) instead. Handlers run through the same guards, interceptors, filters and schemas as other transports. Services are matched by their name below the package (`HeroService`) or their full name (`hero.HeroService`). A method of the proto with no handler answers UNIMPLEMENTED. `GrpcContext` has `getMetadata()` (grpc-js' `Metadata`), `getMetadataMap()`, `sendMetadata()`, `getCall()`, `getPath()`, `cancelled`, and `signal`: an AbortSignal aborted when the client cancels or its deadline passes. The requests of a stream ending is no proof that the client half-closed: a cancel ends them too, and grpc-js says it was a cancel only a moment later, so `ctx.cancelled` (and `ctx.signal`) can still say nothing when the iteration ends. Under load that's the rule rather than the exception. Pass it to what the handler awaits. On a cancel the server stops reading the handler's stream and no longer waits for it when it drains, but code still running in the handler runs to its end unless it watches `signal`. A handler whose proto method doesn't exist gets a warning at startup.
  - **Status codes.** `throw new RpcException({ code: status.NOT_FOUND, message: 'no hero' })` answers with that status code and message. Pass `details` to set the status message instead, and `metadata` (a `Metadata`) to send trailers. `new RpcException('nope')` answers UNKNOWN with `nope`, and any other error answers UNKNOWN with `Internal server error`, as on other transports. A response of `undefined` or `null`, or a unary handler whose stream ends empty, answers INTERNAL. A client's calls reject with an `RpcException` whose `getError()` is `{ code, message }`, with the trailers as its non-enumerable `metadata`.
  - **Clients.** `createClient()` and `ClientsModule` return a `ClientGrpc` for `Transport.GRPC`. `getService(name)` returns each proto method under its own name and its camelCase name, taking `(request or requests, metadata?, callOptions?)` and returning a `ReplyStream`. Breaking out of an iteration cancels the call. A streamed reply holds at most 64 responses the reader hasn't taken, then pauses the call until it catches up. A request left out (`method(undefined, metadata)`) is the empty message. The client's `timeout`, when set, is each call's deadline unless the call passes its own `deadline`. Without one, or with 0, there is no deadline. `getClientByServiceName(name)` returns grpc-js' own client of the service, for what the wrapper doesn't cover (response metadata, `call.getPeer()`). `connect()` waits for a channel to be ready, up to the client's `timeout` (10 s without one). `connected` says whether one is ready now. After `close()`, calls reject with `RpcConnectionError` until `connect()` opens the client again. `send()` and `emit()` aren't supported and reject with an error saying so.
  - **Options.** `url` (default `localhost:5000`; a server's port 0 picks a free one, read from `app.port`), `package` (one or several), and `protoPath` with `loader` (`@grpc/proto-loader` options), or a `packageDefinition` loaded already. Also `credentials` (grpc-js `ServerCredentials` / `ChannelCredentials`, default insecure), `channelOptions`, `maxSendMessageLength`, `maxReceiveMessageLength`, `maxMetadataSize`, `keepalive` (mapped onto the `grpc.keepalive_*` channel options) and `onLoadPackageDefinition(definition, server)` (to add reflection or health services). On draining, the server refuses new calls with UNAVAILABLE and lets calls in flight finish. Once `drainTimeout` passes, `close()` waits up to a second for what was already answered to go out, then cancels what's left.

- **Shutdown.** `app.close()` (and SIGTERM with `enableShutdownHooks()`) stops accepting connections, replies "The remote service is shutting down" to new requests on open ones, and waits up to `drainTimeout` (10s) for handlers in flight to reply before closing connections. Events that arrive while it drains are still handled. It drains in `beforeApplicationShutdown`, before providers' `onApplicationShutdown`, so handlers can still use them.
- **Health and outbox.** `microserviceCheck({ client: 'MATH' })` (or `{ transport, options }`) in `bunavel/health` checks a service accepts a connection. `microservicePublisher({ client, mode?: 'emit' | 'send', pattern?, data? })` in `bunavel/outbox` publishes outbox messages through a client.
- **Custom transports.** `{ strategy }` takes a `ServerTransport` (`listen(dispatcher, routes)`, `stopAccepting()`, `close()`), and a client's `customClass` returns a `ClientTransport`; the dispatcher, pipeline and drain are shared. `dispatcher.dispatch(packet, context, reply, settle?)` calls `settle({ handled, internalError, rejected, failed, error? })` once a message's handlers and replies are done, for a transport that acknowledges deliveries (RMQ acks with it, Kafka commits with it). `failed` says a handler ended with an error no filter answered, and `error` is the first such error as thrown.

### Pre-request hooks

A pre-request hook runs before guards on every message and event a server handles, on every transport. Use it to set context for the whole call (a tenant id from a header, in an AsyncLocalStorage), to measure, or to answer early:

```ts
const tenant = new AsyncLocalStorage<string>();

const app = await Bunavel.createMicroservice(AppModule, {
  transport: Transport.NATS,
  preRequestHooks: [TenantHook], // a provider of some module, so it can inject
});
app.registerPreRequestHook(
  (ctx, next) => tenant.run(ctx.header('x-tenant') ?? 'public', next), // the handler and its services see it
  async (ctx, next) => {
    const started = performance.now();
    try {
      return await next();
    } finally {
      metrics.record(ctx.pattern, performance.now() - started);
    }
  },
);

// A client sends headers with a request or an event:
await orders.send('order.get', { id }, { headers: { 'x-tenant': 'acme' } });
await orders.emit('order.placed', order, { headers: { 'x-tenant': 'acme' } });
```

- **Order.** Hooks run in the order given: the `preRequestHooks` option first, then each `registerPreRequestHook()` call. Then come guards, interceptors, validation and the handler. On a hybrid app, `app.connectMicroservice(...)` returns the microservice to call `registerPreRequestHook()` on. Hooks are registered before the server starts; later calls throw. A server without hooks has no extra stage.
- **`next()`.** It runs the rest of the pipeline once and resolves to the handler's result. A hook that calls it replies with that result, whatever it returns itself (`await next()` without `return` is fine). A hook that catches the error `next()` rejects with replies with what it returns instead. A second call rejects.
- **Answering early and refusing.** A hook that returns without calling `next()` replies with its return value, and guards and the handler never run. One that throws refuses the message: the handler's filters get the error, as they would a guard's, and it counts as a rejection.
- **Context.** A hook gets the message's `RpcContext`: `pattern`, `data`, `kind`, `id`, `transport` (the transport's own context), `state`, and `header(name)`. `header()` ignores the name's case. It reads the transport's own headers first (Kafka, NATS, AMQP and MQTT 5 headers, gRPC metadata), so a sender can't mask one a broker or proxy set, then the headers a bunavel client sent: `send()` and `emit()` take `headers`, text values only (anything else is a `TypeError`), and trace context the app adds wins over a header of the same name. Numbers and bytes a transport carries come back as text.
- **Cancellation and tracing.** Hooks run inside the message's call. `ctx.signal` and `callSignal()` work in them, and a checkpoint before each hook stops an aborted call there. A message's span and log context cover its hooks too. A streamed reply (an `async *` handler, an Observable) runs after `next()` resolved; each step of it runs in the context the hook called `next()` in, so an AsyncLocalStorage set around `next()` reaches its body. For that, a hook's `await next()` gets a wrapper around the stream, not the object the handler returned (`instanceof` checks on it fail).
- **Scope.** Hooks run once per handler: an event two handlers listen to runs them twice, each time with that handler's context. A message no handler takes runs none. Class hooks are the providers of the module that lists them (any module of the app, not only the root): one no module provides, or a request-scoped one, fails at start. `handle` may be a method or an arrow property.

HTTP routes have [middleware](#middleware) for this: it runs before guards. WebSocket upgrades run no middleware: use guards on the gateway, and interceptors (with `inheritAppConfig` for global ones) on its messages.

### In-process transport

`Transport.IN_PROCESS` puts the client and the server in the same process, with no sockets. A server listens on a named bus (`options: { name }`, default `'default'`) instead of a port, and clients with the same name connect to it. Use it to test message handlers without a network, or to build a modular monolith whose modules talk through message patterns, so that splitting one out into its own service later changes only the transport.

```ts
// One app: the orders module serves message handlers, the checkout module calls them.
@Module({
  imports: [
    OrdersModule, // @MessagePattern / @EventPattern handlers
    ClientsModule.register([
      { name: 'ORDERS', transport: Transport.IN_PROCESS, options: { name: 'orders' } },
    ]),
  ],
  controllers: [Checkout], // injectClient('ORDERS').send({ cmd: 'order.total' }, items)
})
class AppModule {}

const app = await Bunavel.create(AppModule);
app.connectMicroservice({ transport: Transport.IN_PROCESS, options: { name: 'orders' } });
await app.startAllMicroservices();
await app.listen({ port: 3000 });
```

To split the orders module out into its own service, move it into its own app and change the transport on both sides. The handlers, the `Checkout` code and the replies and errors it sees stay the same:

```ts
// orders service
const orders = await Bunavel.createMicroservice(OrdersModule, {
  transport: Transport.TCP,
  options: { host: '0.0.0.0', port: 3001 },
});
await orders.listen();

// the app, minus OrdersModule and connectMicroservice()
ClientsModule.register([
  { name: 'ORDERS', transport: Transport.TCP, options: { host: 'orders', port: 3001 } },
]);
```

Testing message handlers works the same way. Overrides work as usual (`overrideGuard()`, `overrideInterceptor()` and `overrideFilter()` take enhancers written for `RpcContext` too), and `close()` stops the server and frees the bus:

```ts
const app = await Test.createTestingModule({
  imports: [
    OrdersModule,
    ClientsModule.register([{ name: 'ORDERS', transport: Transport.IN_PROCESS }]),
  ],
})
  .overrideGuard(InternalOnly)
  .useValue({ canActivate: () => true })
  .compile();
app.connectMicroservice({ transport: Transport.IN_PROCESS });
await app.startAllMicroservices();
const orders = app.get(ClientsModule.token('ORDERS'));
expect(await orders.send({ cmd: 'order.total' }, [1, 2])).toBe(3);
await app.close();
```

- **It behaves like TCP.** `test/microservices-in-process-parity.test.ts` runs the same handlers and calls over both transports and expects identical results: replies, streams, every error shape, guards, schema validation, filters, interceptors, timeouts, aborts, missing handlers, drain and close.
- **Payloads are JSON.** Requests and replies are serialized to JSON and parsed on the other side, just as on the wire. `structuredClone` would be the cheaper-looking choice, but it keeps `Date`s, `Map`s, `undefined` and `BigInt`s that TCP turns into strings, drops or refuses. A handler that worked in-process could then break after the swap. With JSON, a handler gets its own copy of the caller's data (and the caller its own copy of the reply), a `Date` arrives as its ISO string, and what JSON can't hold fails exactly as over TCP. Sending a `BigInt` or a cycle rejects with JSON's `TypeError`, and a reply JSON can't encode is logged and answered with Internal server error. `maxBufferSize` (16 MiB of JSON, as for TCP) applies too. A bigger request closes the connection on the server, and a bigger reply closes it on the client (`Bad reply: Frame of … characters exceeds …`), with the same `RpcConnectionError`s TCP gives.
- **Handlers don't run in the caller's stack.** A request reaches the server on a microtask. As over TCP, the handler runs in the `AsyncLocalStorage` context `listen()` was called in, never the caller's, so it doesn't see the caller's Drizzle transaction or request store. One difference: `await client.emit()` resolves after the handler's synchronous part has already run, which TCP doesn't promise. Don't rely on that. The handler gets an `InProcessContext` (`getBus()`, `getPattern()`) as its transport context, and `@MessagePattern(p, { transport: Transport.IN_PROCESS })` limits a handler to this transport.
- **Before the server listens.** As with TCP, a client fails instead of queueing. `send()`, `emit()` and `connect()` reject with `RpcConnectionError` ("No in-process microservice is listening on bus …"), just as a refused connection does, and the next call tries again. Start the server (`startAllMicroservices()` or `listen()`) before the first call. Clients connect lazily, so a client injected at boot is fine.
- **Lifecycle.** One server per bus: a second one on the same name fails at `listen()`, like a port in use. Apps on different buses never see each other's messages, so give each app its own name when tests run concurrently. Draining turns new clients away and answers "The remote service is shutting down" on connected ones, while replies in flight still arrive. Closing the server fails requests still in flight with `RpcConnectionError: Connection closed`, and closing the client fails its requests with `Client closed` and stops any reply it was streaming. A client reconnects on its next call, as over TCP. In a hybrid app, an in-process microservice drains and closes in `onApplicationShutdown`, after the HTTP server has stopped. HTTP requests still in flight during `app.close()` can then still call it. TCP and Redis microservices drain earlier, in `beforeApplicationShutdown`. Close clients you create yourself with `createClient()` (`ClientsModule` closes its own): an open client stays on its server's connection list, as an open TCP socket would.
- **Nothing keeps the process alive.** There are no sockets or timers, so a process with a server and clients left open still exits on its own. The event loop keeps turning even though nothing waits on I/O: after 1024 packets delivered on microtasks (counted across the whole process), the next ones wait for one `setImmediate`, in order. A streamed reply also yields every 256 KiB. So a caller that polls with back-to-back requests, or a stream from a source that never waits, still lets timers (a timeout, an abort), other requests and HTTP accepts run.
- **Health and outbox.** `microserviceCheck({ client })` (or `{ transport: Transport.IN_PROCESS, options: { name } }`) is up while a server listens on the bus. `microservicePublisher({ client })` publishes outbox messages through an in-process client like any other.

## GraphQL

`bunavel/graphql` serves a GraphQL endpoint on the app's own `Bun.serve` route table. It is a thin layer over graphql-js (16 or 17, whichever the app installs), with no server framework underneath. Subscriptions use the graphql-ws protocol on Bun's native WebSocket, through the same `websocket` handler that gateways use. `graphql` is a peer dependency (`^16.8.1 || ^17.1.0`): `bun add graphql@16` or `bun add graphql@17`. The package imports the app's copy, so the schema and execution share one graphql-js. Boot fails on any other major version, and warns on a 16 older than 16.8.1 (CVE-2023-26144, a denial of service in validation). The only other dependency is `graphql-ws`, which has no dependencies of its own; the package uses only its transport-agnostic `makeServer`.

**Choosing graphql-js 16 or 17.** Pick 16 for speed. graphql-js 17 creates an `AbortController` for every operation and aborts it with no reason when the operation ends, which builds a `DOMException` and its stack trace on every request.

How much faster 16 is, measured two ways (Apple Silicon, other work running, load average about 4, so read the ratios rather than the absolute numbers):

- In process: an app with one `@Query() hello` resolver, `{ hello }` POSTed through `app.handle()` in a loop (20,000 warm-up requests, then 5 rounds of 50,000). 16 handled about 330k req/s and 17 about 197k req/s, so 16 is about 1.7× as fast. This measures only bunavel and graphql-js, without the network.
- Over HTTP: oha with 128 connections against `app.listen()`, 5 s per query after 1 s of warm-up, median of 3 interleaved runs. The server had a `hello` query and a `user(id)` query whose `posts` field has a resolver (`@ResolveField`). On `{ hello }`, 16 served 63.8k req/s (p50 1.97 ms) and 17 served 53.2k (2.30 ms), about 20% more for 16. On `{ user(id: "1") { id name posts { id title } } }`, 16 served 53.1k (2.32 ms) and 17 served 46.2k (2.67 ms), about 15% more.

Pick 17 for graphql-js' own cancellation. Resolvers can read `info.getAbortSignal()`, and when the client leaves, execution stops at once without waiting for resolvers already running. On both versions, `ctx.signal` and `callSignal()` abort when the client leaves, and bunavel checks before each resolver method runs (and before its guards, interceptors and the method itself). So after a disconnect no later resolver method starts, including a mutation's later fields. On 16, the operation still waits for resolvers that are already running, then its result is dropped. Plain functions in the `resolvers` option and default field resolvers aren't checked.

Other differences:

- Both versions quote the value of an invalid variable in their error messages: 16 in `got invalid value <value>`, 17 in `found: <value>`, and the built-in scalars in `cannot represent ... value: <value>`. bunavel removes the quoted value and keeps the path into the variable.
- A custom `GraphQLScalarType` that should work on 16 uses `serialize`, `parseValue` and `parseLiteral`; 17 reads those names too. **On 16, a scalar written only with 17's `coerceOutputValue`, `coerceInputValue` and `coerceInputLiteral` silently passes values through unchanged**, because 16 ignores those names.
- Incremental delivery (`@defer`/`@stream`) isn't supported with either.

The test suite runs on 17. `bun run test:graphql16` runs the GraphQL tests again on 16, and `bun run typecheck` checks the package against both versions' types.

```ts
@ObjectType()
class Recipe {
  @Field(() => ID) id!: string;
  @Field(String) title!: string;
  @Field(String, { nullable: true }) notes?: string | null;
  @Field(() => [String]) tags!: string[];
  @Field(() => Date) createdAt!: Date; // the DateTime scalar
  authorId!: string; // no @Field: not in the schema
}

@InputType()
class NewRecipe {
  @Field(String) title!: string;
  @Field(() => Int, { defaultValue: 2 }) servings!: number;
}

@Resolver(() => Recipe)
@UseGuards(AuthGuard) // guards, interceptors and filters from bunavel, unchanged
class RecipeResolver {
  private readonly recipes = inject(RecipesService);

  @Query(() => [Recipe])
  @Args(PageArgs) // an @ArgsType class: its fields become the arguments
  list(page: PageArgs) {}

  @Query(() => Recipe, { nullable: true })
  @Args('id', () => ID)
  recipe(id: string) {}

  @Mutation(() => Recipe)
  @Args('input', () => NewRecipe, { schema: NewRecipeSchema }) // validated first (zod, valibot...)
  add(input: z.output<typeof NewRecipeSchema>) {}

  @ResolveField(() => Author)
  @Parent()
  @Context()
  author(recipe: Recipe, context: GraphQLContext) {
    return context.loader(this.recipes.authorById).load(recipe.authorId); // batched per request
  }
}

@Module({
  imports: [GraphQLModule.forRoot({ autoSchemaFile: 'schema.gql', maxDepth: 10 })],
  providers: [RecipesService, RecipeResolver],
})
class AppModule {}
```

- **Types.** `@ObjectType`, `@InputType`, `@ArgsType`, `@InterfaceType` and `@Field` work on properties, getters and methods. `registerEnumType(Enum, { name })` turns a TypeScript enum into a GraphQL enum (the schema shows the keys; resolvers see the values). `createUnionType({ name, types: () => [A, B] as const })` creates a union. The built-in scalars are `ID`, `Int`, `Float` and `DateTime`. `String`, `Number` (Float), `Boolean` and `Date` (DateTime) map to scalars, and any `GraphQLScalarType` works as a custom scalar. Standard decorators have no runtime type information, so a field always states its type: `@Field(String)`, `@Field(() => [Post])`. Use a function when the type is declared later in the file. Fields are non-null by default. `nullable: true`, `'items'` or `'itemsAndList'` relaxes that. A class that extends an `@InterfaceType` class implements that interface and inherits its fields. Object types that the schema reaches only through an interface are added automatically. Interfaces and unions resolve a value's type from its `__typename`, then from its class (the nearest `@ObjectType` it is an instance of); a custom `resolveType` may return a class or a type name. `PartialType`, `PickType`, `OmitType` and `IntersectionType` derive a class's fields (`@InputType() class UpdateRecipe extends PartialType(NewRecipe) {}`: extend the result and decorate it). They keep getters and methods behind the fields, but not constructors or property initializers. `PartialType` makes list items nullable where they were. `@HideField('password')` on a subclass leaves inherited fields out, and a name that isn't an inherited field throws. `DateTime` input must be an ISO 8601 date-time with a time zone.
- **Resolvers.** `@Resolver()` providers are found in every module. `@Query`, `@Mutation`, `@Subscription` and `@ResolveField` take the field's type and options (`name`, `description`, `nullable`, `deprecationReason`, `complexity`). Standard decorators can't decorate parameters, so `@Args`, `@Parent`, `@Context` and `@Info` are method decorators. List them in parameter order, between the field decorator and the method. A method with none of them receives the `GqlExecutionContext` (`ctx.args`, `ctx.parent`, `ctx.context`, `ctx.info`). `@Args({ name, type, schema })` is the object form of `@Args(name, type, { schema })`, and `@Args({ type: () => PageArgs })` that of `@Args(PageArgs)`. If the object type already declares a field, `@ResolveField('name')` without a type resolves it. A resolver subclass that decorates an inherited method again replaces the parent's declaration. Request-scoped resolvers get one instance per HTTP request; over WebSocket, one per connection (built from the upgrade request, ended when the socket closes). Guards, interceptors and filters used only by resolvers get `onModuleInit` and `onApplicationBootstrap`, like route enhancers.
- **Schema-first.** Pass `typePaths: ['src/**/*.graphql']` (Bun.Glob; relative or absolute) or `typeDefs`, and resolvers bind by name: `@Resolver('Author')` with `@ResolveField('posts')`, and `@Query()` (the method name) or `@Query('name')`. `extend type` across files is merged. `resolvers: { DateTime: scalar, Node: { __resolveType }, Query: { version: () => '1' } }` covers scalars, abstract types and plain functions. A resolver method for a field the SDL doesn't declare fails boot.
- **Enhancers.** `@UseGuards`, `@UseInterceptors`, `@UseFilters` and `@SetMetadata` work on resolver classes and methods, in the same order as on routes: guards, interceptors, argument validation, then the method. Request-scoped enhancers and `overrideGuard()` in tests work too. Enhancers receive a `GqlExecutionContext`, registered as the `graphql` enhancer context. It also has `req`, `headers`, `cookies`, `user`, `state`, `ip()` and `route.metadata` (`route.path` is `'Query.recipes'`), so a guard written for HTTP routes works on resolvers unchanged. `getType()` returns `'graphql'`, and `GqlExecutionContext.create(ctx)` narrows a shared enhancer's context. The app's global guards, interceptors and filters run on queries, mutations and subscriptions. They run on `@ResolveField` methods only with `fieldResolverEnhancers: true`, so an auth guard doesn't run once per list item. A subscription's enhancers run once, when it starts.
- **Errors.** An `HttpException` becomes a GraphQL error with its message, `extensions.code` (`FORBIDDEN`, `UNAUTHENTICATED`, `NOT_FOUND`, `BAD_USER_INPUT` for validation failures with `extensions.issues`, and so on), and `extensions.status`. The app's `mapErrors()` mappers run first, so database constraint errors map as on routes. A thrown `GraphQLError`, or an error carrying its own `extensions.code`, passes through unchanged. Anything else is reported to `onUnhandledError` and sent as `Internal server error`, unless `maskErrors: false`. `formatError(formatted, error)` has the last say over each error sent. A `context` option that throws answers a request error the same way (its HttpException's status, else 500), and over WebSocket an Error message for that operation. A filter's return value becomes the field's value. An `Error` returned or thrown by the filter becomes the field's error.
- **HTTP.** The endpoint follows GraphQL over HTTP. It accepts POST with a JSON body, and GET with `query`, `variables` and `operationName` for queries only (a mutation over GET gets a 405). With `Accept: application/graphql-response+json`, request errors are 4xx; otherwise the response is `application/json` with 200. Bodies over `maxBodySize` (default `'1mb'`, also the WebSocket message limit) get 413. A chunked body that middleware already read with `ctx.readBody()` was bounded by the middleware's limit, not this one. Documents over `maxTokens` (default 10000) fail to parse. Valid documents of up to 8 KB are cached after parsing and validation (`documentCacheSize`, default 1000), so the cache's memory stays bounded. In the worst case, where every entry is an 8 KB query, each entry holds about 80 KB once parsed: around 80 MB at the default size, and around 0.4 GB at 5000 entries. Execution aborts when the client disconnects (on graphql-js 16, before the next resolver method), and nothing is logged for it. `app.use()` and module middleware run on it, and their Context reaches resolvers as `context.http`. `app.handle('/graphql', ...)` runs operations without a port.
- **Subscriptions.** A `@Subscription` method returns an `AsyncIterable`: `pubSub.subscribe('commentAdded')` from the in-process, typed `PubSub`, or an async generator. `filter` drops events per subscriber, and `resolve` maps them; by default the field reads `payload[fieldName]` when it exists, otherwise the whole payload. Subscriptions are served with the `graphql-transport-ws` subprotocol on the endpoint's path. They are on by default when the schema has a Subscription type. `subscriptions: { onConnect, connectionInitWaitTimeout, origin }` checks `connectionParams` (returning false closes the socket with 4403). Origins are checked like a gateway's, with `'same-host'` as the default. `context.connectionParams` reaches resolvers, and `app.close()` closes the sockets. With `Accept: text/event-stream`, any operation, subscriptions included, streams as Server-Sent Events in graphql-sse's format; `sse: false` turns this off. When the client disconnects, even while guards are still running, the subscription's source is returned. Each event is resolved with fresh loaders. A source that throws sends a masked error result, then completes. An SSE stream keeps the request scope (its own, or one middleware opened) until the stream ends.
- **Loaders.** `defineLoader(batch, { maxBatchSize, cache, cacheKey })` declares a batch function; typically it is a field of the service that owns the data. `context.loader(def)` returns that request's instance. Every `load()` made while resolving one level goes to `batch` in a single call, with each key loaded once per request. `batch` returns values in key order (an `Error` fails one key) or a `Map`. `loadMany`, `prime` and `clear` are also available.
- **Limits and validation.** `maxDepth` and `maxComplexity` reject operations before they run. Each field costs its `complexity`, 1 by default. Fragments are followed (each measured once, so a document of fragments spreading each other stays cheap to check), and introspection is free. The rules are also exported as `depthLimit(n)` and `complexityLimit(n)`. `validationRules` adds your own, and `introspection: false` turns introspection off (the default is on unless `NODE_ENV` is `production`).
- **GraphiQL.** A browser GET of the endpoint without a query serves GraphiQL 6, with a graphql-ws client for subscriptions. It is **on only when `NODE_ENV` isn't `production`**, because the page loads its scripts from esm.sh. The versions are pinned, but the modules esm.sh serves aren't integrity-checked. The page has a strict Content-Security-Policy: its own inline scripts are allowed by hash, other scripts only from esm.sh, and `frame-ancestors 'none'`. Set `graphiql: true` (or `{ title }`) to serve it in production, or `false` to turn it off everywhere.
- **Schema.** `inject(GraphQLSchemaHost).schema` and `.printSchema()` are available once the app has initialized. The schema is built in `onApplicationBootstrap`, after `app.useGlobalGuards()` and the rest of the setup. `autoSchemaFile` writes the SDL at boot, only when it changed, so `bun --watch` doesn't restart on its own output. `sortSchema`, `orphanedTypes` and `transformSchema` adjust the schema. Use `GraphQLModule.forRootAsync({ inject, useFactory })` for options that come from other providers. An invalid schema fails boot.
- **Not supported (yet).** Federation, schema directives in code-first (`@Directive`), `@Extensions`, `@Scalar()` provider classes (pass a `GraphQLScalarType`), incremental delivery (`@defer`/`@stream`), batched HTTP requests (an array body), the legacy `subscriptions-transport-ws` protocol, and TypeScript type generation from SDL.

## Distributed locks

`bunavel/locks` has distributed locks: `@OnOneInstance`, `@WithoutOverlapping`, `@LeaderElection`, `Locks.acquire()` / `withLock()`, fencing tokens, and typed errors (`LockNotAcquiredError`, `LockLostError` and `LockStoreTimeoutError`, all extending `LocksError`). Postgres (on `Bun.sql`), Redis (on `Bun.redis`) and in-memory stores are built in.

`@Cron` and `@Interval` fire on every instance, so with three instances a nightly export runs three times. Add `@OnOneInstance()`:

```ts
@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!),
    ScheduleModule.forRoot(),
    LocksModule.forRoot({ store: postgresLockStore() }), // or redisLockStore(); ttl: '30s', storeTimeout: '10s'
  ],
  providers: [Invoices, Billing],
})
class AppModule {}

class Invoices {
  private readonly sql = inject(Sql);

  @Cron('0 2 * * *')
  @OnOneInstance({ context: true }) // one instance runs each tick; the others skip it (debug log)
  @WithoutOverlapping({ context: true }) // optional: a slow run never overlaps the next tick
  async exportNightly(lock?: LockContext) {
    for (const batch of await this.pending()) {
      lock!.signal.throwIfAborted(); // aborts with LockLostError if the lease is lost
      await this.sql`update exports set rows = ${batch}, token = ${lock!.fencingToken}
                     where id = 1 and token <= ${lock!.fencingToken}`; // fenced write
    }
  }
}

@LeaderElection('billing-leader') // a singleton provider, active on one instance
class Billing {
  onLeadershipAcquired(lock: LockContext) {} // start consuming; lock.signal aborts on loss
  onLeadershipLost(reason: LeadershipLostReason) {} // 'lost' | 'shutdown' | 'error'
}

class Reports {
  private readonly locks = inject(Locks);

  async rebuild() {
    // Rejects with LockNotAcquiredError if still taken after 5 s.
    return this.locks.withLock('reports:rebuild', (lock) => this.build(lock.signal), {
      wait: '5s',
    });
  }

  async maybe() {
    await using lock = await this.locks.acquire('reports:rebuild'); // null if taken; released at block end
    if (!lock) return;
  }
}
```

- **Leases, not flags.** A lock is a lease of `ttl` (default `'30s'`) in a store every instance shares. The holder renews it every `ttl / 3` while it works. If the holder dies, the lease expires and another instance can take it. A `RUN_JOBS=true` instance breaks during rolling deploys, and a plain `SET NX` key expires under a holder that paused (GC, a slow query) while it keeps writing.
- **Fencing tokens.** Every acquisition gets a token greater than any issued before for that key. A lease can still expire under a paused holder, which then wakes up and writes after the next holder has started. To stop that write, pass `lock.fencingToken` with it and have the write refuse anything lower than the last token it accepted, in the same statement. Say instance A takes `export` with token 41 and pauses for 40 s in a GC. Its lease expires, B takes token 42 and writes `token = 42`. A wakes up and sends `... where token <= 41`, which matches nothing, so its stale write is refused. Checking `lock.held` before writing doesn't help, because the pause can come between the check and the write.
- **`acquire(key, { ttl, wait, signal })`** resolves a `Lock` (`key`, `fencingToken`, `signal`, `held`, `release()`, `[Symbol.asyncDispose]`) or `null` if the key stayed taken. `wait` (default 0: one try) retries with backoff, and `signal` stops the wait. **`withLock(key, fn, options)`** runs `fn(lock)` and releases the lock afterwards, even if `fn` throws. `lock.signal` aborts with a `LockLostError` (`key`, `fencingToken`, `detectedBy`) when the lock is lost. `detectedBy` is `'renewal'` if the store refused a renewal, `'deadline'` if `ttl` passed without a confirmed renewal (the deadline counts from when the renewal was _sent_, so it is never late), `'shutdown'` if the lock was still held at `app.close()`, or `'error'` if a leader stepped down because `onLeadershipAcquired` threw. A store call that takes longer than `storeTimeout` (default `'10s'`) rejects with `LockStoreTimeoutError` (`key`, `method`, `timeoutMs`). If the store grants the lock after that, the lock is released again. All three errors extend `LocksError`, and none carries an HTTP status.
- **`@OnOneInstance({ key?, ttl?, context? })`** works on any provider method, not only scheduled ones. The default key is `ClassName.method`. The first instance to run it takes the lease `<key>:owner` and keeps it while it's up, so it runs every later tick. Ownership is sticky, rather than a lock taken per tick, because of clock skew: if A finished a 10 ms run and released, B's scheduler could fire the same tick 50 ms later and run it again. Ownership doesn't depend on the job succeeding: an owner whose job throws on every tick keeps the lease (and keeps failing) for as long as it is up, so watch for repeated failures in your logs. Other instances skip, resolving `undefined` without calling the method. Ticks aren't queued or caught up, so a job should do whatever is due when it runs. On shutdown the lease is handed back, but a lease whose run started within `handoverGrace` (default `'1s'`) is kept until that time has passed, so a late tick elsewhere skips.
- **`@WithoutOverlapping({ key?, ttl?, context? })`** takes the lock `<key>` for each run and releases it at the end, and a call that finds it held is skipped, on any instance. Without `@OnOneInstance` that means one run at a time across all instances. Put together, the two decorators share one key: the lease is `<key>:owner` and the run lock is `<key>`. Locks aren't reentrant: a decorated override that calls a decorated `super.method()` under the same key (the default key is the instance's class name, so it is the same) finds its own run lock held and skips the parent. Give one of them its own `key`.
- **`@LeaderElection(key, { ttl? })`** goes on a singleton provider. Election starts at bootstrap, and non-leaders retry every `ttl / 3`. `onLeadershipAcquired(lock)` may run for the whole term, for example `while (!lock.signal.aborted) await consumeBatch()`. It runs on its own, so it never delays the election, a lost lease or shutdown. When the leader closes, `lock.signal` aborts (`detectedBy: 'shutdown'`), then it gets `onLeadershipLost('shutdown')`, then the lease is released once the acquired hook has returned, and another instance takes over within `ttl / 3`. Each of those waits is bounded by `shutdownTimeout`, so a hook that never returns can't hang `app.close()`. A leader that dies is replaced once its lease expires. If its lease is lost while it runs, the signal aborts (`'renewal'` or `'deadline'`) and it gets `onLeadershipLost('lost')` right away, even if the acquired hook is still running. By then another instance may already lead. A new term waits until the previous term's `onLeadershipAcquired` has returned, so two terms' hooks never overlap. The hook must therefore return once `lock.signal` aborts. One that never returns keeps this instance out of the election for good. That's safe, since another instance leads, but it is logged once, naming the class and key, after waiting `ttl`. If `onLeadershipAcquired` throws, the signal aborts (`'error'`), it gets `onLeadershipLost('error')`, and only then is the lease released. Hooks are checked at compile time: `@LeaderElection` on a class with neither hook, or with a mistyped one, is an error. `inject(Locks).isLeader(key)` reports the current state.
- **The lock context, without AsyncLocalStorage.** With `{ context: true }`, a decorated method gets its fencing token and signal through its last parameter, which must be declared `lock?: LockContext`. The wrapper fills it in, and callers leave it out, so `jobs.exportNightly()` still compiles and `@Cron`, which calls with no arguments, works unchanged. When there are several calls at once, each one gets its own context through its own argument, so nothing is shared or looked up, and bunavel needs no ALS. `inject(LockContext)` was ruled out: without ALS, an injected object can't tell which of two concurrent runs is asking. The context is opt-in because at runtime the wrapper only knows the method's `length`, not its parameter types, so it can't tell `lock?: LockContext` from `id?: string` or a required parameter called with nothing (an `@OnEvent` listener emitted without a payload). Without `context`, arguments pass through untouched and any signature works. With it, the types require the last parameter to be exactly `lock?: LockContext`: not required, not `unknown`, `any`, an unconstrained generic or a wider union, and no rest parameters, and a `lock?: LockContext` parameter without `context: true` is an error too, since it would stay `undefined`. Stacked decorators each need `context: true`. At runtime the slot (`length - 1`) is filled only when it is missing or `undefined`. A `LockContext` that a caller forwards there (say, one decorated method passing its `lock` to another) is replaced by the method's own, so writes are never fenced with another key's token. Anything else in the slot throws a `LocksError` naming the method, rather than being overwritten. That happens with a default parameter value before the context, because it shifts `length`, or with a caller that passes more arguments than declared, such as `@OnEvent`, which adds the event name. With `context: true`, a default value before the context is caught at class definition only when `length` drops to 0, as in `(batch = 100, lock?)`. In `(id, batch = 100, lock?)`, `length` is 1, and the first call throws, because `id` sits in the computed slot. JavaScript exposes no parameter count beyond `length`, so this can't be caught earlier without parsing the function's source. A method whose result can't be `undefined` (`Promise<number>`) is refused whatever the options, because a skipped call resolves `undefined`.
- **Stores.** `postgresLockStore({ table?, connection?, sql?, createTable? })` uses SqlModule's connection (a named one with `connection`), or Bun's default `sql`. It stores leases in a table (`key`, `owner`, `fencing_token`, `expires_at`) and draws tokens from a sequence. Acquiring is one `INSERT ... ON CONFLICT (key) DO UPDATE ... WHERE owner IS NULL OR expires_at <= clock_timestamp()`. Concurrent acquirers serialize on the row, so exactly one gets it. Expiry runs on the database clock, so instances whose clocks drift still agree. The token is `greatest(nextval(seq), previous + 1)`. Renew and release are updates that check the owner, and release keeps the row so tokens keep growing. The table is created at boot (safe from many instances at once), or call `lockTableSql()` / `createLockTable(sql)` from your migrations and set `createTable: false`, and boot then checks that the table and sequence exist. The statements are written for Postgres's default READ COMMITTED. If the connection defaults to REPEATABLE READ or SERIALIZABLE, a caller that loses a race gets a serialization failure (40001), and the store reports that as "not acquired". It doesn't use `pg_advisory_lock()`: an advisory lock is tied to one session (it would pin a pooled connection), can't be renewed or expire, and has no fencing token. `redisLockStore({ prefix?, connection?, client? })` uses RedisModule's connection, or Bun's default `redis`. It runs three Lua scripts via `EVALSHA`: `SET NX PX` plus `INCR` of a fencing counter, then a renew and a release that each check the owner. Its caveat: Redis replication is asynchronous, so a failover to a replica that hadn't received the latest writes, or a restart without persistence, can hand a key to two holders and repeat tokens. Run Redis with AOF and `maxmemory-policy noeviction`. (Bun's client doesn't support Redis Cluster or Sentinel.) Where a lost lease would corrupt data, check fencing tokens at the write or use Postgres. `memoryLockStore()` only excludes callers within one process. It's the default, and boot fails with it when `NODE_ENV=production` unless `allowInMemoryStorage: true` is set. Your own store implements `LockStore` (`acquire`, `renew`, `release`, optional `init`).
- **Testing a store.** `lockStoreContract(() => store, { callers?, concurrent?, expiryTtl? })` from `bunavel/locks/testing` returns `{ name, run }` cases for any runner: `for (const c of lockStoreContract(() => store)) test(c.name, c.run)`. It covers refusal, owner checks, expiry, renewal, strictly increasing tokens, ttls past 32 bits, odd keys, and races: 16 concurrent acquirers on a free key, on an expired key, and during a release, where exactly one may win. Two apps booted in one test with the same `memoryLockStore()` behave like two instances.
- **Lifecycle.** The store's `init()` runs in `onModuleInit`, bounded by `storeTimeout`: Postgres creates (or, with `createTable: false`, checks) its table, and Redis sends `PING`, so a missing table or an unreachable store fails boot. Elections start in `onApplicationBootstrap`. On `app.close()`, from `onModuleDestroy` on, decorated calls skip and leaders hand over. `beforeApplicationShutdown` then waits up to `shutdownTimeout` (default `'10s'`) for decorated calls still running, and releases every lock this process holds, aborting their signals with `'shutdown'`. Those waits keep the process alive (their timers aren't unref'd), so `enableShutdownHooks()` doesn't exit before the releases land. A lease lost on its deadline is also released (owner-checked) in the background, in case the store still holds it, and a lock the store grants after its `ttl` has already passed is handed back rather than returned. All of that happens before SqlModule and RedisModule close their connections. Request-scoped or transient classes with these decorators fail boot, and so does a decorator on a static or `#private` method.

## Transactional outbox

`bunavel/outbox` is a transactional outbox on `Bun.sql`: `Outbox.add(tx, ...)`, a relay, `@OnOutboxMessage` handlers with inboxes, `OutboxInbox`, `OutboxDeadLetters` and typed errors. Saving a row and then calling `queue.add()` or `inngest.send()` is a dual write: a crash or a failed publish between the two leaves them disagreeing. Here the message is a row written in your transaction, and a relay publishes it after commit, retrying until the publisher accepts it.

```ts
@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!), // Postgres, MySQL or SQLite
    QueueModule.forRoot({ connection: process.env.REDIS_URL }),
    QueueModule.registerQueue({ name: 'emails' }),
    OutboxModule.forRoot({
      publishers: {
        emails: queuePublisher({ queue: 'emails' }), // BullMQ job, jobId = message id
        inngest: inngestPublisher(), // Inngest event, id = message id
        events: eventsPublisher(), // in-process EventEmitter
        hooks: (message, { signal }) =>
          fetch(url, { method: 'POST', signal, body: JSON.stringify(message) }),
      },
      route: (m) => (m.topic.startsWith('email.') ? 'emails' : 'inngest'),
      relay: { pollInterval: '1s', batchSize: 100, lease: '30s', leader: true }, // leader: needs LocksModule
      retry: { attempts: 20, backoff: { delay: '1s', factor: 2, maxDelay: '5m' } },
      retention: { published: '1d' },
    }),
  ],
  providers: [Orders, StockReservation],
})
class AppModule {}

class Orders {
  private readonly sql = inject(Sql);
  private readonly outbox = inject(Outbox);

  place(order: Order) {
    return this.sql.begin(async (tx) => {
      await tx`insert into orders ${tx(order)}`;
      await this.outbox.add(tx, [
        { topic: 'order.placed', key: order.id, payload: order }, // same key: published in commit order
        { topic: 'email.receipt', payload: { orderId: order.id }, delay: '5m' },
      ]);
    }); // rolled back? the messages are gone too
  }
}

class StockReservation {
  private readonly sql = inject(Sql);

  @OnOutboxMessage('order.placed', { consumer: 'stock-reservation' }) // runs in this process
  reserve(order: Order, ctx: OutboxHandlerContext<Order>) {
    return this.sql.begin(
      (tx) =>
        ctx.processInTransaction(tx, async () => {
          await tx`update products set reserved = reserved + 1 where id = ${order.productId}`;
        }), // the inbox record commits with the update: exactly once
    );
  }
}

// The receiving side of a queue job (or an Inngest function): dedup by message id.
@Processor('emails')
class Emails {
  private readonly inbox = inject(OutboxInbox);
  async process(job: Job) {
    await this.inbox.process('receipts', job.id!, () => mailer.send(job.data)); // skips a seen id
  }
}
```

- **`outbox.add(tx, message | message[])`** takes the handle of `sql.begin((tx) => ...)` (a savepoint's works too), or a Drizzle transaction on Bun.sql (see [Drizzle ORM](#drizzle-orm)), and refuses the connection itself with `OutboxTransactionRequiredError`. A message is `{ topic, payload, key?, headers?, id?, availableAt? | delay? }`. The payload is serialized with `JSON.stringify` when `add()` runs. The id defaults to a UUIDv7 and is what consumers dedup by. `outbox.transaction(fn)` runs `sql.begin(fn)` and wakes this process's relay after commit; `outbox.notify()` does only the wakeup; `outbox.stats()` returns `{ pending, ready, inFlight, dead, oldestPendingAgeMs, lagMs }`.
- **`@OnOutboxMessage(topic, { consumer, inbox? })`** handles a topic on a singleton provider, through the built-in `local` publisher (the reserved name). Every handler of the topic runs, concurrently. If one throws, the message is retried, and the handlers that already succeeded are skipped by their inbox. The handler gets `(payload, ctx)`, and `ctx` holds `message`, `consumer`, `attempt`, `signal` (aborts at `publishTimeout`) and `processInTransaction(tx, work)`. With `inbox: false` it runs on every delivery. A topic routes to `local` when a handler has it, else to the only publisher configured, else `route(message)` decides. A message with nowhere to go is retried (`OutboxNoHandlerError`), not dead-lettered, so a rolling deploy can add the handler.
- **Publishers.** `queuePublisher({ queue, jobName?, data?, jobOptions? })` adds a BullMQ job through `@bunavel/queue` with `jobId` set to the message id, so a redelivery while the job still exists adds nothing (keep finished jobs at least a lease long, or dedup in the processor). `inngestPublisher({ name?, data? })` sends an event through `@bunavel/inngest`'s client with `id` set to the message id, which Inngest dedups for 24 hours, and `ts` set to the creation time. `eventsPublisher({ event?, payload? })` calls `emitAsync()` on `@bunavel/events`' emitter. A listener's error retries the message only if the listener sets `suppressErrors: false`. A function `(message, { signal }) => ...`, an object with `publish()`, or `functionPublisher(fn)` is a custom publisher. Each factory imports its peer package at boot, so only the one you use has to be installed. A publisher resolving means accepted. Throwing retries, and `NonRetryableMessageError` dead-letters at once. `microservicePublisher({ client, mode?, pattern?, data? })` emits (or, with `mode: 'send'`, sends and waits for the reply, so a handler error retries) through a `bunavel/microservices` client, the topic as the pattern by default.
- **Delivery is at-least-once.** A relay claims a batch by leasing rows to a random token for `lease` (default `'30s'`) and bumping `attempts`. On Postgres the claim is one statement, a `FOR UPDATE OF m SKIP LOCKED` CTE plus the `UPDATE ... RETURNING` that leases. On MySQL it's a short READ COMMITTED transaction: `SELECT ... FOR UPDATE SKIP LOCKED`, the `UPDATE`, then a read. A claim that loses a race (deadlock 1213, or MariaDB's 1020) is retried at once, a few times. On SQLite it's one `UPDATE ... WHERE seq IN (SELECT ... LIMIT n) RETURNING *` under the database's single write lock. Every later write (published, retry, dead) is fenced by that token, so a relay that paused past its lease changes nothing, reports `lease-lost`, and the message may have been published twice. Times come from the database clock (`clock_timestamp()`, `now(3)`, `unixepoch('subsec')`), so relays on skewed hosts agree. A crash mid-publish leaves the lease to expire, and another relay publishes again. The crashed attempt counts toward `attempts`, and a message claimed again after its last attempt is dead-lettered as `exhausted` without being published, so a message that crashes the process can't crash-loop the relays. No publish starts unless it can finish (`publishTimeout`) inside its batch's lease: once the lease is too short for another, the rest of the batch is handed back with its attempt refunded. So no batch outlives its lease, whatever `batchSize` and `concurrency` are. Consumers absorb the duplicates with an inbox.
- **Per-key ordering.** A claim takes a keyed message only when no earlier message with its key is pending, so a key's messages are published one at a time, in order, and a failing head holds the key until it succeeds or is dead-lettered. Commit order equals insert order because writers of one key wait for each other: a transaction-scoped `pg_advisory_xact_lock` on Postgres, a row of `<table>_keys` on MySQL (upserted with `ON DUPLICATE KEY UPDATE` and locked until commit; retention deletes rows no pending message uses), the single writer on SQLite. Keyless messages have no order. Keys passed to one `add()` are locked in sorted order, but two transactions that call `add()` more than once with keys in opposite orders can deadlock on Postgres and MySQL like any two transactions locking rows in opposite orders; the database aborts one, so add a transaction's keyed messages in one call, or retry.
- **Retries and dead letters.** A failed attempt is retried after `backoff` (`delay` 1s, `factor` 2, `maxDelay` 5m, `jitter` `'equal'`, `'full'` or `'none'`, or a function). After `retry.attempts` (20) the message is dead-lettered as `exhausted`. `NonRetryableMessageError`, or `retryIf(error, attempt, message)` returning false, dead-letters it at once as `rejected`. A publish past `publishTimeout` (default `lease / 3`, at most 80% of `lease`) fails the attempt with `OutboxPublishTimeoutError` and aborts its `signal`. Dead letters stay in the table: `inject(OutboxDeadLetters)` has `list({ topic?, key?, limit?, offset? })`, `get(id)`, `requeue(target)` and `purge(target)`, where the target is an id, ids, or `{ ids?, topic?, key?, failedBefore?, all? }`. An empty filter is refused. A requeued message keeps its id, so inboxes skip consumers that already ran.
- **Wakeups.** The relay loops at once while batches come back full, and otherwise waits for `pollInterval` (default `'1s'`). On Postgres, `add()` also sends `NOTIFY <table>_ready` in the transaction. The server delivers it on commit and drops it on rollback, and relays `LISTEN` through Bun's `sql.listen()`, which keeps one dedicated connection and re-subscribes after a reconnect (each resubscribe wakes the relay, to catch up on notifications lost while it was down). In the test suite a message committed by another instance reached a relay polling every 1.5 s in about 10 ms with LISTEN, against 1.4 s by polling. MySQL and SQLite have no NOTIFY: `outbox.transaction()` wakes the local relay, and other instances poll.
- **Single relay, shutdown.** `relay.leader: true` (or a key) runs the loop only on the instance holding a `@bunavel/locks` lease. The others retry every `ttl / 3`, and a lost lease ends the term. Without it every instance relays, which is safe because claims never overlap. SHUTDOWN_SIGNAL stops claiming the moment `app.close()` starts. The claimed messages that haven't started are handed back at once (their attempt refunded), and `beforeApplicationShutdown` waits up to `relay.shutdownTimeout` (default `'10s'`) for publishes in flight, all before SqlModule closes its connection. Publishes still running after that get their `signal` aborted. One that ends on the abort is handed back uncharged (shutdown is not the message's fault, so it never dead-letters a healthy message); one that ignores the signal keeps its lease and is published again once it expires. The poll and election timers keep the process alive, so a worker that only calls `app.init()` keeps relaying, and exits once `app.close()` stops them. API-only instances set `relay.enabled: false`. `inject(OutboxRelay)` has `runOnce()`, `start()`, `stop()`, `notify()`, `stats()`, `sweep()`, `active` and `on(listener)`.
- **Inbox.** `inbox.processInTransaction(tx, consumer, id, work)` inserts `(consumer, id)` in your transaction (a `sql.begin()` handle or a Drizzle transaction on Bun.sql) (`ON CONFLICT DO NOTHING`, `INSERT IGNORE` on MySQL), then runs `work(tx)`. It's exactly-once for writes in the same database: a concurrent second delivery waits on the row and then finds it. `inbox.process(consumer, id, work)` is for side effects outside the database. It skips a recorded id, runs `work`, and records the id after `work` succeeds, so a crash in between runs `work` again; pass the id on as the provider's idempotency key. Both resolve `{ duplicate: true }` or `{ duplicate: false, result }`. `inbox.prune(olderThan)` (or `retention.inbox`) forgets old records.
- **Schema.** Two tables, `outbox_messages` and `outbox_inbox` (`table`, `inboxTable`), plus `outbox_messages_keys` on MySQL. Times are epoch milliseconds in `bigint` columns on every dialect, and payloads are JSON text. `ensureSchema` (default true unless `NODE_ENV=production`) creates them at boot, safely from several instances at once. Without it, boot checks they exist and fails with `OutboxSchemaError`. `outboxSchemaSql('postgres' | 'mysql' | 'sqlite', { table?, inboxTable? })` returns the DDL for your migrations. There's no migration framework.
- **Retention and metrics.** Published rows are deleted after `retention.published` (default `'1d'`; `0` deletes each row as it's published), swept every `retention.interval` (`'5m'`) in batches by the relay (the leader, with `leader`). Every relay event (`published`, `retry-scheduled`, `dead-lettered`, `lease-lost`) goes to `onEvent`, to `relay.on()`, and to the `node:diagnostics_channel` channel `bunavel:outbox:<type>`. A throwing subscriber is logged, never allowed to fail a delivery. `outboxCheck({ maxBacklog?, maxOldestPendingAgeMs?, maxLagMs?, maxDead? })` in `bunavel/health` reports the stats and is down past any limit you set. `oldestPendingAgeMs` counts only messages that are due, so one scheduled for later (or backing off before a retry) doesn't trip it.
- **SQLite.** Bun's SQLite client has one connection, and a plain statement sent while a `sql.begin()` is open on it runs inside that transaction. So the relay and the inbox run each of their own statements in a `BEGIN IMMEDIATE` transaction of their own, which waits for yours to end instead of joining it: a relay never sees (or publishes) a message from a transaction that later rolls back, and its bookkeeping never rolls back with yours. The flip side: don't call `relay.runOnce()`, `inbox.process()`, `inbox.has()` or `inbox.record()` without a `tx`, `outbox.stats()` or the dead-letter methods from inside an open `sql.begin()` on the outbox's SQLite client. They wait for the transaction they're called from, so that transaction never ends, and because the client is one connection every later `sql.begin()` queues behind it: the wedge is permanent, until the process restarts. Inside a transaction use the forms that take it: `add(tx, ...)`, `processInTransaction(tx, ...)`, `inbox.has(consumer, id, tx)` and `inbox.record(consumer, id, tx)`. Relays in several processes on one file are safe (the busy timeout makes them take turns); two clients on one file in one process block each other, because Bun runs SQLite on the JS thread.
- **MySQL / MariaDB.** Tested on MySQL 8 and MariaDB 11. Ids, keys and consumer names compare case-sensitively (`utf8mb4_bin`). Claims run at READ COMMITTED, so MariaDB 11.6+'s `innodb_snapshot_isolation` (on by default, applies to REPEATABLE READ) doesn't fail them; your own transactions keep your isolation level.

## Webhooks

`bunavel/webhooks` sends and receives signed webhooks. Outgoing: `Webhooks.dispatch(tx, ...)` in your transaction (through the outbox, so nothing is sent on rollback), fan-out to subscribed endpoints, Standard Webhooks signatures, retries with backoff and `Retry-After`, auto-disable, secret rotation, a delivery log, SSRF-safe delivery and secrets encrypted at rest. Incoming: `@VerifyWebhook(name)` checks the signature against the raw body (Standard Webhooks, Stripe-style, GitHub or your own scheme), enforces a replay window, and skips ids it has already processed.

```ts
@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!), // Postgres, MySQL or SQLite
    OutboxModule.forRoot(), // outgoing webhooks travel through it
    WebhooksModule.forRoot({
      eventTypes: ['order.shipped', 'order.cancelled'],
      store: {}, // Bun.sql: SqlModule's connection (or store.sql / store.connection)
      retry: { attempts: 13, backoff: { delay: '10s', factor: 3, maxDelay: '8h' } }, // the default: about 2 days
      disableEndpointAfter: '5d',
      secretRotationOverlap: '24h',
      encryption: { keys: process.env.WEBHOOK_KEYS!.split(',') }, // 32-byte keys; the first encrypts
      delivery: {
        timeout: '15s',
        allowHttp: false,
        allowPrivateNetworks: false,
        userAgent: 'acme-webhooks/1',
      },
      worker: { enabled: true, pollInterval: '1s' },
      receivers: {
        payments: { scheme: 'standard', secret: process.env.PAYMENTS_WEBHOOK_SECRET! },
        carrier: {
          scheme: 'stripe',
          header: 'carrier-signature',
          secret: process.env.CARRIER_SECRET!,
        },
        github: { scheme: 'github', secret: process.env.GITHUB_WEBHOOK_SECRET! },
      },
    }),
  ],
})
class AppModule {}
```

`WebhooksModule.forRootAsync({ imports, inject, useFactory })` takes the same options from a factory. `outbox.topic` and `outgoing` decide which providers exist, so they go beside `useFactory`. The module is global: `Webhooks`, `WebhookEndpoints`, `WebhookDeliveries`, `WebhookWorker`, `WebhookVerifier`, `WebhooksEvents` and `WebhooksStorage` can be injected anywhere.

### Sending

```ts
class Orders {
  private readonly sql = inject(Sql);
  private readonly webhooks = inject(Webhooks);

  async ship(order: Order) {
    await this.sql.begin(async (tx) => {
      await tx`update orders set status = 'shipped' where id = ${order.id}`;
      await this.webhooks.dispatch(tx, {
        type: 'order.shipped',
        tenant: order.partnerId,
        data: order,
      });
    }); // rolled back? nothing is ever sent
    this.webhooks.notify(); // deliver now instead of at the next poll
  }
}
```

`dispatch()` writes an outbox message in `tx` (a `sql.begin()` handle, or a Drizzle or Prisma transaction on Bun.sql, as `Outbox.add()` takes). After commit, the relay hands it to the fan-out, which creates one delivery per enabled endpoint of the tenant subscribed to the type. A delivery is unique per message and endpoint, so a redelivered message creates nothing new. A message id is used once: it's the `webhook-id` receivers deduplicate by, so an id dispatched again with another tenant, type or body (possible with your own `id` once outbox retention has forgotten the first) is refused with `WebhookMessageConflictError` and the outbox dead-letters it, rather than sending the first body or being dropped by receivers. The body is `{ type, timestamp, data }`, serialized once and stored as text, so every attempt and replay sends the same bytes.

Each request carries `webhook-id` (the message id, the same on every attempt), `webhook-timestamp` and `webhook-signature` (`v1,` + base64 HMAC-SHA256 of `id.timestamp.body`, keyed with the `whsec_` secret), as the [Standard Webhooks](https://www.standardwebhooks.com/) spec defines. Receivers can verify with any Standard Webhooks library.

### Endpoints

```ts
const endpoints = inject(WebhookEndpoints);
const scope = { tenant: partner.id }; // every call is tenant-scoped

const { endpoint, secret } = await endpoints.create(scope, {
  url: 'https://partner.example.com/hooks',
  eventTypes: ['order.shipped'], // or ['*']
  description: 'orders',
  metadata: { contact: 'ops@partner.example.com' },
}); // `secret` (whsec_...) is shown once; pass `secret` to bring your own
await endpoints.list(scope, { limit: 50, after: lastId });
await endpoints.get(scope, endpoint.id);
await endpoints.update(scope, endpoint.id, { eventTypes: ['*'], enabled: true }); // enabled: true re-enables
const rotated = await endpoints.rotateSecret(scope, endpoint.id); // { secret, previousSecretExpiresAt }
await endpoints.getSecret(scope, endpoint.id);
await endpoints.delete(scope, endpoint.id);
```

Another tenant's endpoint is "not found" (`WebhookEndpointNotFoundError`, status 404). URLs and types are checked when saved: `InvalidWebhookEndpointError` (400) for anything but https (unless `allowHttp`), credentials, fragments, localhost and metadata hosts, blocked IP literals, and types outside `eventTypes`.

After `rotateSecret()`, the old secret keeps signing for `secretRotationOverlap` (24h by default; `{ overlap: 0 }` retires it at once): every request carries both `v1` signatures, so the receiver can switch to the new secret whenever it's ready.

### Deliveries

```ts
const deliveries = inject(WebhookDeliveries);
await deliveries.list(scope, { status: 'failed', endpointId, type, since, limit, after });
await deliveries.get(scope, id); // the delivery, the body sent, and every attempt
await deliveries.retry(scope, id); // or a filter: { endpointId, status: 'failed', since }
await deliveries.stats(scope); // { pending, due, leased, succeeded, failed, lagMs }
await deliveries.stats(); // no scope: every tenant (an operator's view)
await deliveries.prune('30d'); // every tenant's finished deliveries, attempts and messages
```

Each attempt is logged with its status code, duration, error and the first `delivery.maxResponseSize` bytes (4096) of the response. A replay starts a new round with the same `webhook-id` and body, so a receiver that stored the id can answer without running its handler again.

### Retries

- A 2xx is a success. Any other status, a timeout or a connection error is a failed attempt; redirects are never followed.
- Failed attempts are retried with exponential backoff (up to 20% jitter). A `Retry-After` longer than the backoff is waited out, capped at `maxDelay`.
- A 429, 502, 503 or 504 also pauses the endpoint, so its other deliveries wait: for the `Retry-After` when there is one, else 5 seconds doubling per attempt up to a minute. A pause already longer is kept. A success clears the failure clock as it is stored at that moment (so a failure that overlapped the request is cleared too) and a pause that has run out; a pause still running is kept.
- A 410 Gone fails the delivery (`rejected`) and disables the endpoint (`gone`). `retry.retryIf` returning false, or a transport throwing `NonRetryableWebhookError`, fails it at once.
- After the last attempt the delivery fails with reason `exhausted`.
- An endpoint whose every attempt failed for `disableEndpointAfter` (5 days) is disabled (`failing`); a success resets the clock. A disabled endpoint gets no new deliveries, and its pending ones fail (`endpoint-disabled`).

The worker runs in every process with `worker.enabled` (the default). Workers lease deliveries (`worker.lease`, 1 minute) with `FOR UPDATE SKIP LOCKED`, so any number of them share the work, and every result is written only while the lease holds. A round claims no more than `concurrency` lanes can send within the lease (each attempt taking up to `delivery.timeout`), and a claimed delivery that could no longer finish before its lease ends is handed back unsent, so another worker never sends it at the same time. A delivery interrupted by shutdown is handed back uncharged, and `stop()` then `start()` works. Response excerpts and errors are stored without NUL bytes or invalid UTF-8, so a receiver can't make a result unrecordable; if the store still refuses a result, the delivery is handed back with backoff, its attempt charged, and one claimed past its last attempt fails as `exhausted`. A `retryIf` that throws is logged and counts as a failed attempt. `WebhookWorker.runOnce()` runs one round by hand.

### Security

- **Destinations.** https only, unless `allowHttp`. Before every attempt the host is resolved, and every address must be public: loopback, private, carrier-grade NAT, link-local, unique-local (`fc00::/7`), documentation and reserved ranges are blocked, as are IPv6 forms that carry such an IPv4 address (`::ffff:127.0.0.1`, NAT64, 6to4) and Teredo. `allowPrivateNetworks` allows the private ranges and `allowedAddresses` single CIDRs; cloud metadata (`169.254.169.254`, `fd00:ec2::254`, `fd20:ce::254`, `169.254.170.2`, `168.63.129.16`, `100.100.100.200`, `metadata.google.internal`) stays blocked either way. Hostnames are checked in their punycode form, and DNS resolution counts toward `delivery.timeout`. A blocked send fails at once (`destination-blocked`) and emits `destination-blocked`.
- **DNS rebinding.** The request goes to the IP that was checked: the URL carries the IP, `Host` and the TLS `serverName` carry the hostname, so SNI and certificate checks still use the name, and nothing resolves it again. Proxies from the environment are bypassed, and each attempt opens its own connection.
- **Responses.** Redirects are never followed, each attempt has a timeout, and at most `maxResponseSize` bytes are read.
- **Secrets at rest.** With `encryption.keys`, secrets are sealed with AES-256-GCM (WebCrypto), with the endpoint id as associated data so a sealed secret can't be moved to another endpoint. The first key encrypts and every key decrypts: put a new key first, call `WebhookEndpoints.reencryptSecrets()`, then drop the old key. Production without keys logs a warning.

### Receiving

```ts
@Controller('/webhooks')
class PaymentWebhooks {
  private readonly sql = inject(Sql);

  @Post('/payments')
  @VerifyWebhook('payments')
  async receive(ctx: Ctx) {
    const webhook = incomingWebhook<PaymentEvent>(ctx); // { id, timestamp, payload, rawBody, headers }
    await this.sql.begin((tx) =>
      webhook.processInTransaction(tx, (tx) => markPaid(tx, webhook.payload.data)),
    ); // { duplicate } — the id is recorded with your writes, exactly once
    return null;
  }
}
```

`@VerifyWebhook(name)` runs before the handler. It reads the raw body (a copy, so validation and the handler can still read it), checks the signature in constant time, the timestamp against `tolerance` (5 minutes), and that the body is JSON. A failure answers a generic 401 (400 for a body that isn't JSON, 413 past `maxBodySize`); the reason goes only to the `verification-failed` event. An id the inbox already holds is answered with an empty 200 and the handler doesn't run. Otherwise the id is claimed before the handler: a copy that arrives while the first is still being handled gets a 409, so the sender retries it later (and then gets the 200, or runs the handler if the first failed). Claiming and the "already processed" check are one step, so a copy never slips between the first finishing and its own claim. A claim belongs to the delivery that took it (only its owner releases it) and is renewed every `claimTimeout / 3` while the handler runs, so a long handler keeps it, for up to `maxProcessing` (5 minutes): after that renewal stops, so a hung handler can't keep its id answered 409, and the claim expires `claimTimeout` later. One left by a crashed process expires after `claimTimeout` (5 minutes). Claims are dated with each instance's clock, so keep instances' clocks in sync. The id is recorded once the handler succeeds, or by `processInTransaction()` inside your transaction; a handler that throws, or answers 4xx/5xx, leaves it unrecorded, so the sender's retry runs it again. Deduplication uses the outbox inbox (`OutboxInbox`, consumer `webhooks:<name>`), so OutboxModule must be registered unless a receiver sets `dedupe: false`. Ids longer than 64 characters are hashed to fit. Decorators can't mark parameters, so the verified webhook comes from `incomingWebhook(ctx)`.

| Scheme       | Header                                                                 | Signed content                    | Id                                                                    |
| ------------ | ---------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------- |
| `'standard'` | `webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1,...` list) | `id.timestamp.body`, base64       | `webhook-id`                                                          |
| `'stripe'`   | `header` (default `stripe-signature`): `t=...,v1=...`                  | `t.body`, hex, key = secret bytes | the payload's `id`                                                    |
| `'github'`   | `header` (default `x-hub-signature-256`): `sha256=...`                 | the body, hex                     | the unsigned `x-github-delivery` header (set `id` to use signed data) |

GitHub signs no timestamp, so there is no replay window, and its delivery id header isn't signed: set the receiver's `id` to derive the id from the signed body when replays matter. `secret` takes a list during a rotation. For any other sender, extend `WebhookSignatureScheme`:

```ts
class AcmeScheme extends WebhookSignatureScheme {
  verify({ headers, body }: IncomingWebhookRequest, keys: readonly Uint8Array[]) {
    const sent = headers.get('x-acme-signature') ?? this.fail('missing-header');
    const ok = keys.some((key) =>
      WebhookSignatureScheme.matches(sent, Buffer.from(WebhookSignatureScheme.hmac('sha256', key, body)).toString('hex')),
    );
    if (!ok) this.fail('invalid-signature');
    return { id: headers.get('x-acme-id') ?? undefined };
  }
  idFromPayload(payload: unknown) {
    return (payload as { id?: string }).id;
  }
  key(secret: string) {
    return new TextEncoder().encode(secret); // the default
  }
}

receivers: { acme: { scheme: new AcmeScheme(), secret: process.env.ACME_SECRET! } }
```

Outside a route, `inject(WebhookVerifier).verify(name, { headers, body })` verifies raw bytes the same way.

### Storage

`store: { sql?, connection?, prefix?, migrate? }` keeps endpoints, messages, deliveries and attempts on Bun.sql: Postgres, MySQL 8 or SQLite, in tables named `webhook_endpoints`, `webhook_messages`, `webhook_deliveries`, `webhook_attempts` and `webhook_migrations` (`prefix` changes `webhook_`, and may start with `schema.` on Postgres). Without `sql` or `connection` it uses SqlModule's connection, else the outbox's. The schema is migrated at boot unless `NODE_ENV=production` (or `migrate: false`); then boot checks the version, and `migrationSql('postgres' | 'mysql' | 'sqlite', { prefix })` gives the DDL for your migrations. Times are epoch milliseconds from the app's clock. On SQLite, don't call the webhooks services from inside an open `sql.begin()` on the same client: each of their statements waits for that transaction.

Without `store`, everything is kept in memory, for development and tests; production refuses that at boot unless `allowInMemoryStorage: true`. A receive-only service (`outgoing: false`) needs no webhook store: incoming deduplication lives in the outbox inbox table, on OutboxModule's database. Any object implementing `WebhookStore` can be passed instead.

### Events

`delivered`, `retry-scheduled`, `delivery-failed`, `endpoint-disabled`, `destination-blocked` and `verification-failed` go to `onEvent`, `WebhooksEvents.on(listener)`, the `node:diagnostics_channel` channel `bunavel:webhooks:<type>`, `@bunavel/events` as `webhooks.<type>` when EventsModule is registered, and the logger (`logger` option; the console by default).

### Testing

```ts
import { FakeWebhookReceiver, signWebhook } from 'bunavel/webhooks/testing';

const fake = new FakeWebhookReceiver();
WebhooksModule.forRoot({ transport: fake, worker: { enabled: false } });
fake.respondWith(503, 503); // then 204
await relay.runOnce(); // fan out committed messages
await worker.runOnce(); // send one round
expect(fake.sent[0]!.isSignedWith(secret)).toBe(true);

const { headers, body } = signWebhook({
  scheme: 'standard',
  secret,
  payload: { type: 'payment.succeeded', data },
});
await app.handle('/webhooks/payments', { method: 'POST', headers, body });
```

`fake.listen()` also serves the fake on a local port, for end-to-end tests through the real HTTP transport (with `allowHttp` and `allowPrivateNetworks`).

## Durable workflows

`bunavel/workflows` runs durable workflows inside the app, with their state in the app's own database (Postgres, MySQL or SQLite through `Bun.sql`) and no workflow server. A workflow is a class whose `run(ctx, input)` is replayed from the top on every resume; each `ctx.step()` runs once, its JSON result goes to a journal, and a replay answers it from there. Sleeps, signal waits and child workflows suspend the instance in the database, so they take no memory and survive restarts.

```ts
const Approval = new WorkflowSignal<{ approved: boolean }>('approval');

@Workflow('order.fulfil', {
  version: 1,
  timeout: '7d',
  concurrency: { limit: 20, key: (o: Order) => o.tenantId },
})
class FulfilOrder implements WorkflowRunner<Order, Receipt> {
  private readonly payments = inject(Payments);
  private readonly stock = inject(Stock);

  async run(ctx: WorkflowContext, order: Order): Promise<Receipt> {
    const hold = await ctx.step('reserve-stock', () => this.stock.reserve(order), {
      compensate: (hold) => this.stock.release(hold), // undone if a later step fails or it's cancelled
    });
    const charge = await ctx.step(
      'charge',
      ({ idempotencyKey, signal }) => this.payments.charge(order, { idempotencyKey, signal }),
      {
        retry: { attempts: 5, backoff: { delay: '2s', factor: 2, maxDelay: '1m' } },
        timeout: '30s',
      },
    );
    await ctx.commit('charged'); // nothing before this is undone any more

    const decision = await ctx.waitForAny('review', {
      approved: ctx.signalWait(Approval),
      expired: ctx.timer('2d'),
    });
    if (decision.key === 'expired' || !decision.value.approved) ctx.fail('not approved');

    const [label, invoice] = await Promise.all([
      ctx.step('label', () => this.stock.label(hold)),
      ctx.executeChild(SendInvoice, { orderId: order.id, chargeId: charge.id }),
    ]);
    await ctx.sleep('cool-off', '1h');
    return { label, invoice };
  }
}

@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!),
    WorkflowsModule.forRoot({
      store: {}, // SqlModule's connection; { connection: 'name' } or { sql } pick another
      worker: { concurrency: 20, leaseDuration: '30s', shutdownTimeout: '10s' }, // false on API-only processes
    }),
  ],
  providers: [Payments, Stock, FulfilOrder, SendInvoice],
})
class AppModule {}

class Orders {
  private readonly sql = inject(Sql);
  private readonly workflows = inject(WorkflowClient);

  place(order: Order) {
    return this.sql.begin(async (tx) => {
      await tx`insert into orders ${tx(order)}`;
      await this.workflows.start(FulfilOrder, order, { id: `order-${order.id}`, transaction: tx }); // rolled back with the order
    });
  }

  approve(orderId: string) {
    return this.workflows.signal(
      `order-${orderId}`,
      Approval,
      { approved: true },
      { id: `approve-${orderId}` },
    );
  }
}
```

- **Steps.** `ctx.step(name, fn, { retry, compensate, timeout, heartbeatTimeout })` runs `fn` at least once and journals its result (it goes through JSON, live and on replay alike). `fn` gets `{ idempotencyKey, signal, attempt, progress, heartbeat }`: `idempotencyKey` is `<instance id>:<step name>` on every attempt, so pass it to the system the step calls for exactly-once effects. `signal` is the step's call signal (`callSignal()` in services the step calls returns it); it aborts on `timeout`, a lapsed `heartbeatTimeout`, a cancel, a lost lease or shutdown. `heartbeat(progress)` checkpoints JSON progress, which a retry gets as `progress`. Retries default to 3 attempts, 1s doubling to 5m with equal jitter (module `retry`, `@Workflow({ retry })`, or per step; a number, or `false` for one attempt). A retry's backoff is written to the journal and the instance suspends until it, so it survives a restart. `NonRetryableStepError` (or `retryIf` returning false) fails the step at once. A failed step rejects in `run()` with `StepFailedError` (its `cause` is the last error), which `run()` may catch; uncaught, the instance fails.
- **Waiting.** `ctx.sleep('name', '1h' | { until })` (or `ctx.sleep(duration)`, auto-named) is a durable timer. `ctx.waitForSignal(signal, { name?, key?, timeout?, match? })` resolves with the payload, or `null` after `timeout`. Signals are stored until taken, and each is taken by one wait: one sent before the wait is kept, and `client.signal(id, name, payload, { id })` with a repeated `id` is a no-op. A signal sent to `{ key }` goes to whatever waits with that `key` (the first to take it). `match` looks through up to 1,000 pending signals per attempt (oldest first), and a signal it passes over doesn't wake the instance again. `ctx.waitForAny(name, { a: ctx.signalWait(...), b: ctx.timer('1d'), c: childHandle })` resolves `{ key, value }` for the condition that occurred first (by time, then declaration order), journaled once.
- **Children.** `ctx.executeChild(Workflow, input, options?)` starts a child and waits for it; `ctx.startChild()` returns a handle (`id`, `result()`, usable in `waitForAny`). Ids default to `<parent id>:<workflow>:<hash of the input>` (`#2`, `#3`... for the same input again; hashed past 191 characters), which depends on what is started rather than when, so a replay never starts a child twice, even from concurrent branches. A child that doesn't complete rejects with `ChildWorkflowFailedError`. When the parent ends, its unfinished children are cancelled (`parentClose: 'cancel'`, the default), terminated (`'terminate'`) or left running (`'abandon'`). Children inherit the parent's priority. `purge()` keeps a finished child while its parent is unfinished.
- **Compensation.** On failure, cancel or timeout, the `compensate` functions of completed steps run newest first (by completion), each journaled (kind `compensation` under the step's name, idempotency key `<instance id>:compensate:<step>`) and retried like a step. `ctx.commit(name)` drops the compensations of steps that finished before it (by journal time), so a step a concurrent branch finishes after the commit is still undone. A compensation that gives up ends the instance `compensation_failed` (its error is a `CompensationFailedError` whose `original` is what started the unwind); `client.retry(id)` resumes the remaining compensations.
- **Determinism.** Keep I/O in steps, never call `ctx` inside a step function (it throws `WorkflowDefinitionError`), give steps, waits and children unique names, and keep no per-run state on `this` (the class is a singleton). The journal is keyed by each operation's kind and name, not its position, so `Promise.all` over steps, over branches of several steps, and over `executeChild` replays correctly whatever order things settled in. A branch that waits (a sleep, a signal, a child, a retry's backoff) halts only itself: the other branches go on until nothing more can run, and then the instance suspends until the earliest of all their wake times. When `run()` fails, every branch still replays what the journal has before the compensations run, so each completed step is undone. Unnamed operations are named from what they are (`ctx.sleep('5m')` is `sleep:5m`, a keyed `waitForSignal` includes its key; `ctx.sleep({ until })` is counted, `sleep:until`, so compute its time with `ctx.now()` or name it) and numbered when repeated; repeats of the same unnamed operation in concurrent branches are interchangeable, and `ctx.now()` should be named there (`ctx.now('shipped')`). In concurrent branches, await only `ctx` operations: a branch behind a plain `await` (a timer, a fetch) is invisible to the engine, which may end the execution without it; whatever such a branch asks of `ctx` afterwards is refused (nothing runs outside the lease) and logged as "run() awaited something outside ctx". Keep I/O in steps. `ctx.random()` and `ctx.uuid()` (seeded by the instance id) are replay-stable when called in a deterministic order. `Promise.race` and `Promise.any` over durable operations aren't safe: the losers still run and are journaled; use `waitForAny`. A name the journal holds under another kind (a step that became a sleep), or journal entries a run that returned never asked for (a step renamed or removed), fail the instance with `WorkflowNonDeterminismError`. A renamed step is new to the journal, so it runs before the leftover entry is noticed at the end; changing a step's body isn't detected at all. Ship such changes as a new `version`: register the old class (`@Workflow('x', { version: 1 })`) next to the new one until its instances finish; workers claim only versions they register, and `start()` picks the highest. Invalid options (a bad duration, a priority out of range, a throwing backoff) throw in `run()` or fail the instance with `WorkflowDefinitionError`; only store failures are retried.
- **Client.** `start(workflow, input, { id?, transaction?, priority?, concurrencyKey?, rateLimitKey?, timeout?, version? })` resolves `{ id, created, result() }`; the same `id` with the same input returns the existing instance (`created: false`), another input throws `WorkflowIdConflictError`. `startAndWait()` and `result(id, { timeout?, signal? })` wait for the output, rejecting with `WorkflowFailedError` (or `WorkflowResultTimeoutError`, the instance still running). `cancel(id, reason?)` runs compensations and ends it `cancelled` (a pending instance is cancelled at once). `terminate(id)` stops it now, without compensations. `retry(id, { timeout? })` runs a `failed` or `cancelled` instance again from the start (its journal is cleared; steps run again with the same idempotency keys; the signals it had taken are handed back; its children that didn't complete are deleted, so each runs again only when the parent's replay starts it, while completed ones are reused; a descendant still unwinding (compensating, or with a cancel pending) makes it refuse), or resumes a `compensation_failed` one, in one transaction. `delete(id, { force? })`, `getStatus(id, { journal?, children? })`, `list({ workflow?, status?, version?, parentId?, limit?, cursor? })` and `purge({ olderThan, status? })` (finished instances only, plus old signals, rate-limit windows and idle lock rows) round it off. Statuses: `pending`, `running`, `suspended`, `compensating`, `completed`, `failed`, `cancelled`, `compensation_failed`. `ctx.setStatus(value)` stores a custom status (JSON, up to 16 KiB) with the next write.
- **Transactions.** `start()` and `signal()` take `transaction`: a `sql.begin()` handle (or savepoint), a Drizzle transaction, a Prisma interactive transaction client, or a TypeORM transaction's `EntityManager`. The row is written in it, so it commits or rolls back with your writes. A pool, a database, a bare Prisma client or `dataSource.manager` is refused with `WorkflowTransactionRequiredError` (it would commit on its own), and so is any transaction with the in-memory store. The transaction must be on the store's database. On Postgres the insert also sends `NOTIFY` in the transaction, which wakes listening workers on commit.
- **Workers.** A worker claims due instances (lowest `priority` first, unset before any set) by leasing them for `leaseDuration` (default `'30s'`), renewed every third of it; a crashed worker's instances are taken over once their leases expire. Each execution has a lease token of its own and every journal write is fenced by it, so an execution that lost its lease writes nothing; a worker never claims an instance it is still running. It runs up to `concurrency` (10) executions, polls every `pollInterval` (`'1s'`), and on Postgres also wakes on `LISTEN`. A local `start()` or `signal()` wakes it at once. On `app.close()` it stops claiming, aborts its running steps through their signals (a step that ends on that abort isn't charged an attempt), waits up to `shutdownTimeout` (`'10s'`), and hands back whatever is still running. `worker: false` (or `{ autoStart: false }`) runs no loop: such a process still starts, signals and controls instances.
- **Limits.** `concurrency: { limit, key? }` caps executions running at once across every worker (per key: `key(input)` or `start({ concurrencyKey })`); a slot is held only while an execution runs, compensations included, not while the instance sleeps or waits. `rateLimit: { max, duration, key? }` counts executions (resumptions included) in fixed windows, so two adjacent windows can admit up to twice `max`; an instance over the limit waits for the next window. Claims serialize on a lock row per workflow and key, so the limits hold across workers. Groups at their limit are left out of claims, and instances held back wait until an execution of their group ends, so a limited backlog never hides other due work. The highest registered version's limits apply.
- **Schedules.** Declare them on `@Workflow({ schedules: [{ id, cron | every, tz?, startAt?, endAt?, limit?, missed?, overlap?, priority?, input? }] })` or manage them with `client.schedules` (`upsert`, `remove`, `pause`, `resume`, `preview`, `get`, `list`, `trigger`). `cron` takes 5 fields, or 6 with seconds first, read by `Bun.cron.parse()` in `tz` (default `'UTC'`); `every` counts from `startAt` or the schedule's creation. Each occurrence starts the instance `<scheduleId>@<ISO time>`, so a time is never started twice, and `ctx.schedule` holds `{ scheduleId, id, at }`. `missed` decides about occurrences that came due while no worker ran: `'skip'` (default) starts none, `'once'` the latest, `'all'` each (the latest 100; needs `overlap: 'allow'`). `overlap` decides when the previous occurrence is still running: `'skip'` (default), `'allow'`, `'cancel-previous'`, or `'buffer-one'` (start it when the previous ends). A declared `input` may be a function of the occurrence. Pausing skips: `resume()` picks up from the next occurrence. Declared schedules are confirmed every minute by processes that declare them, and removed after five minutes unconfirmed, only by workers that register their workflow. Changing a schedule's spec keeps its count and counts as its last occurrence, so `missed: 'all'` backfills nothing the new spec never had due. An occurrence that already exists with another input (an `input()` that isn't deterministic, fired again after a crash) counts as fired.
- **Storage.** `store: {}` uses SqlModule's connection (`{ connection }` picks a named one, `{ sql }` takes a client, `tablePrefix` defaults to `workflow_`, `schema` sets a Postgres schema). Eight tables: `instances`, `journal`, `signals`, `waits`, `schedules`, `rate_limits`, `locks` and `migrations`; times are epoch ms from the engine's clock (keep hosts' clocks in sync). Migrations apply at boot under a database lock (`migrate`, default true unless `NODE_ENV=production`); otherwise boot checks the schema and fails with `WorkflowSchemaError` when it's behind. `SqlWorkflowStore.migrationSql('postgres' | 'mysql' | 'sqlite', { tablePrefix?, from? })` exports the DDL for your migrations (`from`: the version your tables are at, for only the later migrations; the boot error names it). The store's multi-statement transactions run at READ COMMITTED whatever your default (claims use `FOR UPDATE SKIP LOCKED`); its single statements (journal writes, saves, most claims) run at your connection's level, where a lease that changed under a statement fails it with a serialization error and the store retries it on a fresh snapshot. Your transactions keep their level. An instance whose stored rows can't be decoded is handed back twice and then failed with the reason (the count is kept per worker process, so a restart starts it over); `retry()` runs it again once the rows are fixed. MySQL 8 and MariaDB 10.6+ share the MySQL dialect. Without a store, state lives in a private in-memory SQLite database, which production refuses unless `allowInMemoryStorage: true`. MySQL needs 8.0+ (tested on 8.4). SQLite works across processes on one file; for throughput, set `pragma journal_mode = wal` on your client.
- **Events and tracing.** `workflow.started`, `.completed`, `.failed`, `.cancelled`, `.suspended`, `.compensation-failed`, `step.completed`, `.retry-scheduled`, `.failed`, `custom-status`, `lease-lost`, `workflow-retried`, `workflow-deleted`, `schedule-fired` and `schedule-skipped` go to `onEvent`, to `inject(WorkflowEvents).on()`, and, when EventsModule is registered, to `@OnEvent('workflows.<type>')`. `instrumentation: { execution?(info, run), step?(info, run) }` wraps each execution and step attempt, for spans. Logs go to `logger` (the console by default).
- **Testing.** `new ManualWorkflowClock()` (starting 2026-01-01T00:00:00Z) moves only on `advance('1h')` or `set(date)`. With `worker: false`, `inject(WorkflowWorker).drain()` runs everything due to rest in the foreground (schedules included); `drain({ advanceTimers: true })` also jumps the clock to each next instance timer (sleeps, wait timeouts, retries) until only signal waits remain; schedules fire as the clock passes their times.

```ts
const clock = new ManualWorkflowClock();
const app = await Test.createTestingModule({
  imports: [WorkflowsModule.forRoot({ clock, worker: false })],
  providers: [Payments, Stock, FulfilOrder, SendInvoice],
}).compile();
const workflows = app.get(WorkflowClient);
const { id } = await workflows.start(FulfilOrder, order);
await app.get(WorkflowWorker).drain(); // runs until it waits for the approval
await workflows.signal(id, Approval, { approved: true });
await app.get(WorkflowWorker).drain({ advanceTimers: true }); // through the 1h cool-off
expect(await workflows.result(id)).toMatchObject({ label: expect.any(String) });
```

Throughput of short workflows (3 steps each, no waits; `bun bench/workflows.ts`, 2000 instances, one worker process, Apple M2 Max on a shared machine, Bun 1.4.5; Postgres 17 and MySQL 8.4 in OrbStack; medians of 3 runs):

| Store                                 | Concurrency | Starts/s | Workflows/s | Steps/s |
| ------------------------------------- | ----------: | -------: | ----------: | ------: |
| in-memory (SQLite `:memory:`)         |           1 |   28,000 |       1,800 |   5,410 |
| in-memory (SQLite `:memory:`)         |           8 |   32,300 |       6,960 |  20,880 |
| SQLite file (rollback journal)        |           1 |    2,000 |         364 |   1,090 |
| SQLite file (WAL, synchronous=NORMAL) |           1 |    9,760 |       1,260 |   3,780 |
| SQLite file (WAL, synchronous=NORMAL) |           8 |   12,020 |       5,260 |  15,780 |
| Postgres 17                           |          32 |    4,350 |       1,510 |   4,540 |
| MySQL 8.4                             |          32 |    4,700 |         776 |   2,330 |

Each step is one fenced journal write: a single statement that checks the execution's lease (share-locking the instance row on Postgres and MySQL) and upserts. Writes made together share it: an execution's parallel branches on Postgres and MySQL (one instance row per statement, so it can't deadlock with an app transaction that touches two instances), every execution's writes on SQLite. A claim leases in one statement and reads the journals of instances that ran before; a save that only updates the instance row is one guarded statement (group-committed on SQLite). At concurrency 32 a 3-step workflow costs about 5.2 statements on Postgres and 5.4 on MySQL, claim included.

## Drizzle ORM

`bunavel/drizzle` runs Drizzle ORM on Bun's own drivers: Drizzle's `bun-sql` driver for Postgres, and `bun-sqlite` for bun:sqlite. `DrizzleModule.forRoot()` registers a typed database, `@InjectDrizzle()` or `inject(getDrizzleToken())` injects it, and a `DrizzleTransactionHost` with `@Transactional()` carries a transaction through async calls. It can share SqlModule's pool, so Drizzle, raw `Bun.sql` and the outbox use one set of connections and one transaction.

**Versions.** It works with drizzle-orm 0.45 (`latest`) and 1.0 (the `rc` tag). The suites run on both: 0.45 by default, v1 with `TEST_DRIZZLE_V1=1`. Postgres (Bun.sql) and bun:sqlite work on both. **MySQL needs v1**, and so does SQLite through Bun.sql: 0.45 has no Bun.sql driver for either.

> **bun:sqlite: don't pass an async callback to `db.transaction()`.** Drizzle's `bun-sqlite` driver runs it in bun:sqlite's synchronous transaction, which commits at the callback's first `await`, so a throw after that rolls nothing back. On databases this module builds, `db.transaction(async ...)` throws before anything runs, and a callback that returns a promise or an unexecuted query (`tx => tx.insert(...)`) throws inside the transaction, rolling back what ran before its first `await`. Use `host.withTransaction()` or `@Transactional()`, which await the callback inside `BEGIN`/`COMMIT`, or a synchronous callback that runs its queries (`.run()`, `.all()`) before returning.

> **A client you hand over is never closed by default.** A `client` or `db` is borrowed and stays open unless you set `autoCloseConnection: true` (a `connection` the module opens itself is closed). That matters most for the replicas pattern, a `db` built with `withReplicas()` inside a `forRootAsync()` factory: the module did open those clients, through your factory, so set `autoCloseConnection: true` there, or they stay open after `app.close()`.

```ts
import { drizzle, type BunSQLDatabase } from 'drizzle-orm/bun-sql';
import * as schema from './schema';
type Db = BunSQLDatabase<typeof schema>;

@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!),
    DrizzleModule.forRoot({ sql: 'default', schema }), // share SqlModule's pool
    // DrizzleModule.forRoot({ connection: process.env.DATABASE_URL, schema }), // its own pool
    // DrizzleModule.forRoot({ name: 'cache', client: new Database('cache.db') }), // bun:sqlite
    OutboxModule.forRoot({ publishers: { jobs: queuePublisher({ queue: 'jobs' }) } }),
  ],
  providers: [Orders, Stock],
})
class AppModule {}

class Orders {
  @InjectDrizzle() private readonly db!: Db; // or: = inject(getDrizzleToken<Db>())
  @InjectTransactionHost() private readonly host!: DrizzleTransactionHost<Db>;
  private readonly stock = inject(Stock);
  private readonly outbox = inject(Outbox);

  @Transactional()
  async place(order: NewOrder) {
    await this.host.tx.insert(orders).values(order); // host.tx: the transaction in progress
    await this.stock.reserve(order); // uses host.tx too: same transaction
    await this.outbox.add(this.host.tx, { topic: 'order.placed', key: order.id, payload: order });
  } // throws? the order, the reservation and the message all roll back

  list() {
    return this.db.query.orders.findMany({ with: { lines: true } });
  }
}

// Without the host: Drizzle's own transaction works the same.
await db.transaction(async (tx) => {
  await tx.insert(orders).values(order);
  await outbox.add(tx, { topic: 'order.placed', payload: order });
  await bunSqlOf(tx)`select pg_notify('audit', ${order.id})`; // any Bun.sql API, same transaction
});
```

- **Registration.** Give exactly one source: `connection` (a URL or Bun.sql options; the module opens the client and owns it), `client` (a `Bun.SQL` or bun:sqlite `Database` you opened), `sql` (`true` or `'default'` for SqlModule's connection, or the name of another) or `db` (a database you built with `drizzle()`). `drizzle` is the driver's `drizzle()`; without it the module picks one from the client: `bun-sqlite` for a `Database`, and for a Bun.sql client the `bun-sql` driver of its adapter. `schema`, `relations` (drizzle-orm v1), `logger` and `casing` go to `drizzle()`, and anything else goes in `config`. Unknown keys are refused where `forRoot()` is called, so a typo doesn't pass silently. `forRootAsync()` takes `useFactory` with `inject` and `imports`, `useClass` or `useExisting` (a `DrizzleOptionsFactory` whose `createDrizzleOptions(name)` gets the database's name); the factory's result type is `DrizzleModuleFactoryOptions`. Two registrations with one name fail boot (importing the same `forRoot()` result twice is fine). A SQLite client the module opens from `connection` gets `safeIntegers: true` unless you set it, because Drizzle's v1 Bun.sql SQLite driver requires it; for a borrowed one, Drizzle's refusal is reported with the database's name and that hint. `sql` goes to `forRootAsync()` itself, not to the factory, because the connection is injected before the factory runs. A `connection` client is pinged at boot (`verifyConnection: false` skips it), so a bad URL fails startup.
- **Injection and types.** `getDrizzleToken<Db>(name?)` is the token, typed with your database type (`BunSQLDatabase<typeof schema>`, `BunSQLiteDatabase<...>`). bunavel has no constructor parameter decorators, so `@InjectDrizzle(name?)` goes on a field and the field's annotation is its type. Every database is global, like SqlModule. Several databases need a `name` each, except one, which is `'default'`.
- **Lifecycle.** A client the module opened (`connection`) is closed on shutdown, waiting up to `closeTimeout` seconds (default 5) for queries in flight. A borrowed one (`client`, `db`, `sql`) is never closed; `autoCloseConnection: true` closes a `client` or `db` too (see the note above). With `sql`, SqlModule closes the pool, and `autoCloseConnection` is refused. A `db` from Drizzle's `withReplicas()` counts as all its clients: the primary's and each replica's are pinged by `drizzleCheck()` and, when owned, closed.
- **Transactions.** `inject(getTransactionHostToken<Db>(name?))` (or `@InjectTransactionHost()`) gives the database's host. `host.withTransaction(fn)` and `@Transactional()` run in a transaction, and inside them `host.tx` is the transaction wherever the call goes, through AsyncLocalStorage. Everywhere else it is the database, so repositories can use `host.tx` unconditionally. A call inside a transaction joins it (`propagation: 'required'`); `'nested'` runs in a savepoint that rolls back on its own, and `'requiresNew'` in a separate transaction on another pool connection. `requiresNew` holds two connections per caller, so with `max: N` and N callers at once they all wait for each other: size the pool with headroom. `{ config }` goes to Drizzle's `transaction(fn, config)`, for example `{ isolationLevel: 'serializable' }`, and is refused on a call that joins or nests (it would be ignored); `@Transactional<Db>({ config })` types it by the database. `host.afterCommit(fn)` runs once the outer transaction commits; one added in a savepoint that rolls back is dropped. Work a transaction starts but doesn't await (a timer, a fire-and-forget call) sees no transaction once it has ended: `host.tx` is the database there, `withTransaction()` starts a new one, and `afterCommit()` throws `TransactionFinishedError`. `host.withoutTransaction(fn)` runs with no transaction (see SQLite below). `@Transactional('analytics')` or `{ connection }` picks a database. The method must return a promise, and its class must be built by DI. Core uses AsyncLocalStorage only to carry the current call (see Cancellation), and `bunavel/locks` passes its context as an argument instead. Transactions are different: the transaction has to reach every repository the call touches, through code that doesn't take it as a parameter. So this package keeps one AsyncLocalStorage per database, used only inside these calls; outside them, `host.tx` costs one empty lookup. A transaction doesn't start once the call it runs in (a request, a message) was aborted, and rolls back when it was aborted by the time it would commit; `{ cancellable: false }` opts out (see Cancellation).
- **bun:sqlite transactions.** The host doesn't use Drizzle's synchronous `db.transaction()`: it sends `BEGIN`, awaits the callback, then `COMMIT` or `ROLLBACK`, with savepoints for `'nested'`. Transactions take turns on the one connection, and the turns belong to the bun:sqlite `Database`, so two names or two apps on one client take turns together. `acquireTimeout` (ms) makes a transaction that waits longer for its turn fail, naming the database, instead of hanging behind one that never settles. `'requiresNew'` inside a transaction is refused, because it would wait for the open one forever. As with Bun.sql's SQLite adapter, a query from outside the transaction that runs while it is open runs inside it. That includes `withoutTransaction()`: on SQLite it only makes `host.tx` the database, its queries still land in the open transaction, and starting a transaction in it throws (on Postgres and MySQL it uses the pool). The `db.transaction()` guard is an own `transaction` property on each database the module builds (and on `drizzleInMemory()`); Drizzle's classes aren't patched, and a `db` you pass in is left as it is. When a callback returning a promise is refused, whatever it left running continues on its own, on autocommit, and can't be undone.
- **Outbox.** `outbox.add(tx, ...)` and `inbox.processInTransaction(tx, ...)` take a Drizzle transaction or savepoint directly, including `host.tx` inside a host transaction, so domain rows, outbox messages and inbox records commit or roll back together (`work` gets back the `tx` you passed). The Postgres suite checks commit and rollback both ways. They write through the Bun.sql `sql.begin()` handle under the transaction: Drizzle's `bun-sql` session keeps it as `session.client`, a field outside Drizzle's typed API. `unwrapSql()` in `bunavel/sql` finds it, for the outbox and for `bunSqlOf(tx)` and `host.sql`, which hand it to other Bun.sql APIs. A database, a transaction without that handle (bun:sqlite) or a reserved connection is refused with `OutboxTransactionRequiredError`, naming what was passed. Point Drizzle and the outbox at the same connection, ideally with `sql: 'default'` and OutboxModule's default. The Postgres `NOTIFY` is sent in the transaction, as usual. On MySQL and SQLite, call `outbox.notify()` from `host.afterCommit()` to wake the local relay early.
- **Health.** `drizzleCheck({ connection? })` in `bunavel/health` runs `select 1` on the database's client: Bun.sql, cancelled on timeout, or bun:sqlite. Its default name is `drizzle` or `drizzle:<name>`. With `sql: 'default'` it pings the same pool as `sqlCheck()`, so either is enough. It is needed for databases on their own client.
- **Testing.** `drizzleInMemory({ schema, setup })` builds a fresh in-memory bun:sqlite database that closes with the app. Swap it in with `Test.createTestingModule(AppModule).overrideProvider(getDrizzleToken()).useFactory(() => drizzleInMemory({ schema, setup: (db) => db.run(DDL) }))`. The host and the manager follow the override, and nothing connects to the real database. Drizzle tables are per dialect (`pgTable`, `sqliteTable`), so this suits SQLite schemas only; test Postgres code against Postgres.
- **MySQL and drizzle-orm v1.** drizzle-orm 0.45 (the current `latest`) has Bun.sql drivers only for Postgres. drizzle-orm v1 (release candidate) adds `drizzle-orm/bun-sql/mysql` and `drizzle-orm/bun-sql/sqlite`, which this module picks for a MySQL or SQLite Bun.sql client. Bun.sql SQLite then needs `safeIntegers: true` on the client, or Drizzle refuses it. Drizzle's v1 MySQL driver runs transactions on a reserved connection with a hand-written `START TRANSACTION`, so its handle isn't a Bun.sql transaction, and `outbox.add()` refuses it. Everything else (injection, the host, `@Transactional()`, savepoints) works on MySQL, and the v1 run tests it against MySQL 8. On 0.45, use MySQL through `bunavel/sql` directly. Migrations are drizzle-kit's job; this module doesn't run them.

## Prisma

`bunavel/prisma` registers your generated Prisma 7 client as a provider: `PrismaModule.forRoot()` builds it, connects it at boot and disconnects it on shutdown, `@InjectPrisma()` or `inject(getPrismaToken())` injects it, and a `PrismaTransactionHost` with `@Transactional()` carries an interactive transaction through async calls. It ships `PrismaBunSql`, a Prisma driver adapter on Bun.sql, so Prisma can run on Bun's own Postgres driver and share SqlModule's pool, and an outbox message can commit in a Prisma transaction.

```ts
import { PrismaClient } from './generated/prisma/client'; // generator "prisma-client"

@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!),
    PrismaModule.forRoot({ client: PrismaClient, sql: 'default' }), // Bun.sql, SqlModule's pool
    // PrismaModule.forRoot({ client: PrismaClient, connection: process.env.DATABASE_URL }), // own pool
    // PrismaModule.forRoot({ client: PrismaClient, options: { adapter: new PrismaPg(url) } }),
    OutboxModule.forRoot({ publishers: { jobs: queuePublisher({ queue: 'jobs' }) } }),
  ],
  providers: [Orders, Stock],
})
class AppModule {}

class Orders {
  @InjectPrisma() private readonly prisma!: PrismaClient; // or: = inject(getPrismaToken<PrismaClient>())
  @InjectTransactionHost() private readonly host!: PrismaTransactionHost<PrismaClient>;
  private readonly stock = inject(Stock);
  private readonly outbox = inject(Outbox);

  @Transactional()
  async place(order: OrderInput) {
    await this.host.tx.order.create({ data: order }); // host.tx: the transaction in progress
    await this.stock.reserve(order); // uses host.tx too: same transaction
    await this.outbox.add(this.host.tx, { topic: 'order.placed', key: order.id, payload: order });
  } // throws? the order, the reservation and the message all roll back

  list() {
    return this.prisma.order.findMany({ include: { lines: true } });
  }
}
```

- **Registration.** `client` is your generated `PrismaClient` class or a client you built. A class is built by the module with `options` (its constructor options: `log`, `omit`, `transactionOptions`...) and one adapter: `connection` (a Postgres URL or Bun.sql options: `PrismaBunSql` with a pool of its own), `sql` (`true` or `'default'` for SqlModule's connection, or the name of another: `PrismaBunSql` on that pool), or `options.adapter` (any Prisma driver adapter, such as `@prisma/adapter-pg`). A client you built (`new PrismaClient({ adapter })`, or one from `$extends()`) is used as it is. Unknown keys are refused where `forRoot()` is called. `forRootAsync()` takes `useFactory` with `inject` and `imports`, `useClass` or `useExisting` (a `PrismaOptionsFactory` whose `createPrismaOptions(name)` gets the client's name); `sql` goes to `forRootAsync()` itself, because the connection is injected before the factory runs. A second client needs a `name`, and two registrations with one name fail boot.
- **Lifecycle.** At boot the client is connected (`$connect()`) and runs `SELECT 1` (`verifyConnection: false` skips it), so a bad URL fails startup naming the client. A class the module built is disconnected on shutdown, which closes the pool `PrismaBunSql` opened for `connection`; with `sql`, SqlModule closes its pool. A client you built is left connected unless `autoDisconnect: true`.
- **Transactions.** `inject(getTransactionHostToken<PrismaClient>(name?))` (or `@InjectTransactionHost()`) gives the client's host. `host.withTransaction(fn)` and `@Transactional()` run `fn` in `$transaction(async (tx) => ...)`, and inside them `host.tx` is that transaction client wherever the call goes, through AsyncLocalStorage; elsewhere it is the client, so repositories can use `host.tx` unconditionally. A call inside a transaction joins it (`propagation: 'required'`); `'nested'` runs a nested `$transaction()`, which Prisma 7 runs in a savepoint that rolls back on its own, and `'requiresNew'` a separate transaction on another connection. `{ config }` goes to `$transaction(fn, config)` (`isolationLevel`, `maxWait`, `timeout`) and is refused on a call that joins or nests. Prisma rolls back an interactive transaction that runs longer than its `timeout` (5 s by default), so raise it in `config` or in the client's `transactionOptions` for long ones. `host.afterCommit(fn)`, `host.withoutTransaction(fn)`, `isTransactionActive()` and the behaviour of work left running after a transaction ends (`TransactionFinishedError`) are the same as Drizzle's host. `@Transactional('audit')` or `{ connection }` picks a client. An aborted call's transaction rolls back, as with Drizzle's host (`{ cancellable: false }` opts out).
- **PrismaBunSql.** `new PrismaBunSql(urlOrOptionsOrSql, { schema?, closeClient?, closeTimeout? })` is a Prisma 7 driver adapter (Postgres) on Bun.sql, usable without the module too: `new PrismaClient({ adapter: new PrismaBunSql(process.env.DATABASE_URL) })`. It reads each column's type from Bun.sql's result metadata (`columns`, with the type OID) and hands Prisma the values `@prisma/adapter-pg` does: the suite writes every field type of its schema (scalars, `Real`, enums, `Json`, `Bytes`, `Decimal`, `BigInt`, and `String[]`, `Int[]`, `Real[]` and `Json[]` lists) and compares what the two adapters read back, field by field. It undoes what Bun.sql decodes differently from `pg`: `int4[]` and `real[]` come back as typed arrays over the binary protocol (any query with a parameter) and become plain arrays, and a `real` is reported at its shortest decimal (`0.1`, not `0.10000000149011612`). Errors map to Prisma's codes (`P2002` for a unique violation...), with the SQLSTATE and message as the error's `Code` and `Message`. **Raw JSON parameters:** Bun.sql sends a string bound to a `json`/`jsonb` parameter as a JSON string, where `pg` sends it as text to parse. In a raw query, a string parameter (or a string array, for the `[]` forms) cast with one of these spellings, in any case and spacing, goes through `text` instead, so Postgres parses it as with `pg`: `$1::jsonb`, `$1::json`, `$1::jsonb[]`, `$1::"jsonb"`, `$1::pg_catalog.jsonb`, `CAST($1 AS jsonb)`, `CAST($1 AS json[])` (so `` $executeRaw`... ${JSON.stringify(value)}::jsonb` `` stores the object). String literals, `$tag$` bodies, quoted identifiers and comments are left alone. Not covered, so the text lands as a JSON string: a JSON type Postgres infers from context (`jsonb_typeof(${text})`, a value bound to a JSON column with no cast), and a parameter used both with a cast and bare in one query, which isn't handled reliably. Cast JSON text explicitly in raw SQL. A number or boolean cast to JSON (`${5}::jsonb`, `${true}::jsonb`) fails on PrismaBunSql with `cannot cast type integer to jsonb`, because Bun.sql binds them with a concrete type; pass JSON text (`${'5'}::jsonb`). An interactive transaction is a real `sql.begin()` transaction held open until Prisma commits, and nested ones are savepoints. Date-time parameters carry an explicit `+00:00`, so a `timestamptz` keeps its instant whatever the session's `TimeZone`. A `Bun.SQL` you pass in is left open when Prisma disconnects; one it opened from a URL is closed. Postgres only: Bun.sql's MySQL and SQLite adapters are refused.
- **Outbox.** On `PrismaBunSql` (`connection` or `sql`), each transaction the host opens is bound to the Bun.sql transaction under it, so `outbox.add(host.tx, ...)` and `inbox.processInTransaction(host.tx, ...)` write in Prisma's transaction, savepoints included, and `host.sql` is that Bun.sql handle for any Bun.sql API. Point Prisma and the outbox at one connection, ideally `sql: 'default'` and OutboxModule's default. A transaction Prisma opened itself (`prisma.$transaction()` outside the host) has no such binding, and on another adapter `host.sql` throws.
- **Health.** `prismaCheck({ connection? })` in `bunavel/health` runs `SELECT 1` through the client. Prisma can't cancel a query, so a ping past its timeout is abandoned and reported down.
- **On Bun.** Prisma 7's TypeScript query compiler (no Rust engine) runs on Bun, with `prisma generate`'s `prisma-client` generator (`runtime = "bun"`) and both `PrismaBunSql` and `@prisma/adapter-pg` (`pg` on Bun's `node:net`); the suites run on both. One `@prisma/adapter-pg` caveat that isn't Bun's: it sends date-times without an offset and reads `timestamptz` in the session's zone labelled as UTC, so outside a UTC session (`TimeZone` set on the server or role) the stored instant is shifted and only Prisma reads it back right. Keep that session in UTC, or use `PrismaBunSql`. For the same reason, moving an existing non-UTC database from `@prisma/adapter-pg` to `PrismaBunSql` shifts the `timestamptz` values adapter-pg wrote, since they were stored as local time with no offset. Migrations stay with the Prisma CLI; this module doesn't run them.

## TypeORM

`bunavel/typeorm` registers TypeORM data sources as providers: `TypeOrmModule.forRoot()` builds and initializes a `DataSource` and destroys it on shutdown, `forFeature()` registers repositories, `@InjectRepository()`, `@InjectDataSource()` and `@InjectEntityManager()` inject them, and a `TypeOrmTransactionHost` with `@Transactional()` carries a transaction through async calls, injected repositories included. It runs TypeORM's SQLite driver on bun:sqlite, and adapts TypeORM's entity decorators to the standard decorators bunavel uses.

```ts
import { Column, Entity, ManyToOne, OneToMany, PrimaryGeneratedColumn } from 'bunavel/typeorm';

@Entity('users')
class User {
  @PrimaryGeneratedColumn() id!: number;
  @Column('varchar') name!: string; // give every column its type
  @OneToMany(() => Post, (post) => post.author) posts!: Post[];
}

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      url: process.env.DATABASE_URL,
      autoLoadEntities: true,
    }),
    TypeOrmModule.forRoot({ name: 'cache', type: 'better-sqlite3', database: 'cache.db' }), // bun:sqlite
    TypeOrmModule.forFeature([User, Post]),
  ],
  providers: [Users],
})
class AppModule {}

class Users {
  @InjectRepository(User) private readonly users!: Repository<User>; // or: inject(getRepositoryToken(User))
  @InjectTransactionHost() private readonly host!: TypeOrmTransactionHost;

  @Transactional()
  async signUp(name: string) {
    const user = await this.users.save(this.users.create({ name })); // in the transaction
    await this.host.tx.save(Post, { title: 'hello', author: user }); // same transaction
    return user;
  } // throws? both roll back
}
```

- **Registration.** `forRoot()` takes TypeORM's `DataSourceOptions` plus `name` (a second data source; inject it with `getDataSourceToken(name)`), `autoLoadEntities`, `retryAttempts` (default 0), `retryDelay` (ms, default 3000), `manualInitialization` and, for SQLite, `acquireTimeout` (below). `forRootAsync()` takes `useFactory` with `inject` and `imports`, `useClass` or `useExisting` (a `TypeOrmOptionsFactory` whose `createTypeOrmOptions(name)` gets the data source's name), and `dataSourceFactory(options)` to build the `DataSource` yourself. Data sources are global. The default one is also injectable as the `DataSource` and `EntityManager` classes. Two registrations with one name fail boot before either connects.
- **Repositories and entities.** `forFeature(entities, dataSource?)` provides a repository per entity (a decorated class or an `EntitySchema`) in the module that imports it: `@InjectRepository(User, 'cache')` or `inject(getRepositoryToken(User, 'cache'))`. A tree entity (`@Tree()`) gets a `TreeRepository`. With `autoLoadEntities: true`, the entities of the `forFeature()` calls the app imports for that data source are added to its `entities` (a list or an object map), so you don't list them twice; each app gets its own, not every `forFeature()` the process has seen.
- **Lifecycle.** The data source is initialized at boot, so a bad URL fails startup naming it (after `retryAttempts` retries), and destroyed on shutdown. When a data source fails to initialize, or a name is registered twice, the data sources the app already initialized are destroyed, since the app never gets to close them.
- **Transactions.** `inject(getTransactionHostToken(name?))` (or `@InjectTransactionHost()`) gives the data source's host. `host.withTransaction(fn)` and `@Transactional()` run `fn` in `dataSource.transaction()`, and inside them `host.tx` is the transaction's `EntityManager` wherever the call goes, through AsyncLocalStorage; elsewhere it is `dataSource.manager`. Repositories from `@InjectRepository()` follow it: each is a view of the data source's repository whose `manager` is `host.tx`, so the same injected repository writes in the transaction in progress and on the pool outside one, and so does a custom repository built from it with `extend()`. `@InjectEntityManager()` is `dataSource.manager` and doesn't; use `host.tx` or `host.getRepository(Entity)` there. `propagation: 'nested'` runs in a savepoint (TypeORM's nested `manager.transaction()`), `'requiresNew'` in a transaction on another connection, and `isolationLevel` applies when a transaction starts (refused on a call that joins or nests). `host.afterCommit(fn)`, `host.withoutTransaction(fn)`, `isTransactionActive()` and `TransactionFinishedError` work as in the other hosts. `@Transactional('cache')` or `{ dataSource }` picks a data source. An aborted call's transaction rolls back, as with Drizzle's host (`{ cancellable: false }` opts out).
- **SQLite on Bun.** TypeORM's SQLite drivers need a native addon (`better-sqlite3`) or WebAssembly (`sqljs`). `BunSqliteDriver` gives TypeORM's `better-sqlite3` driver bun:sqlite instead, with the part of better-sqlite3's API it calls (`prepare`, `pragma`, `close`), `timeout` as `busy_timeout`, and BLOBs as `Buffer`. `forRoot({ type: 'better-sqlite3', database })` uses it unless you pass `driver`; with plain TypeORM, pass `driver: BunSqliteDriver`. Like better-sqlite3, `prepare()` refuses a string with more than one statement (bun:sqlite would run the first and drop the rest). It differs in a few places: an object or `undefined` parameter binds `NULL`, `verbose` and `nativeBinding` are ignored, `prepareDatabase` receives the `BunSqliteDriver` (its bun:sqlite `Database` is `.native`), and there is no SQLCipher, so the `key` option (`PRAGMA key`/`rekey`) fails boot rather than writing the database in plain text.
- **One connection, in turns.** TypeORM runs a SQLite data source on one connection and one query runner: two transactions at once would share them (the second becoming a savepoint of the first), and a write from elsewhere while a transaction is open would land in it and roll back with it, though its `save()` had resolved. So on a SQLite data source the host makes them take turns: each host transaction, each `save`/`remove`/`softRemove`/`recover`/`transaction` of `dataSource.manager` (which open a transaction of their own) and each query from outside the transaction in progress waits for the one before to settle; the async context holding the turn runs its queries at once. A transaction begun on the query runner directly (`queryRunner.startTransaction()`, as `synchronize()`, migrations, `createEntityManager().save()` or a query builder with `useTransaction(true)` do) also takes a turn before TypeORM looks at the runner, held until it commits or rolls back; while it is open, other queries run as in plain TypeORM, since its own can't be told apart. Inside such a transaction use `queryRunner.manager`: an injected repository's `save()`, `dataSource.transaction()` or `host.withTransaction()` there waits for the transaction's own turn, until `acquireTimeout`. Two of them at once still nest, the second becoming a savepoint of the first, as in plain TypeORM, and a `startTransaction()` followed only by `release()` holds the turn for good (end it with `commitTransaction()` or `rollbackTransaction()`). `acquireTimeout` (ms, default 30000, `Infinity` for no limit) fails a wait longer than that with `AcquireTimeoutError`, instead of hanging behind a transaction that never settles, or one that awaits work in another async context, which waits for the transaction's turn and so would wait for itself. The turns survive `destroy()` and `initialize()`. Inside a transaction, `withoutTransaction()` only makes `host.tx` the data source's manager: its queries still land in the open transaction, and starting a transaction in it, or `requiresNew` inside one, throws (it would wait for itself).
- **Decorators.** TypeORM's decorators are TypeScript's legacy ones; bunavel uses standard decorators. `bunavel/typeorm` exports TypeORM's entity, column, relation, tree and listener decorators (`Entity`, `Column`, `PrimaryGeneratedColumn`, `ManyToOne`, `JoinColumn`, `RelationId`, `Index`, `Unique`, `Tree`, `BeforeInsert`...) adapted, under the same names and arguments: a member decorator is recorded and applied when the class decorator runs, so columns on a base class reach the entities extending it, and an embedded class's columns (`@Column(() => Address)`, no class decorator) are applied when TypeORM first reads it. `legacy(decorator)` adapts any other one. Standard decorators emit no `design:type`, so every `@Column()` needs its type (`@Column('varchar')`); relations, generated, date and version columns don't. Columns on `accessor` fields come before plain-field columns in the table, as standard decorators apply accessors first. A lazy relation needs `{ lazy: true }` (there is no `Promise` type to read). Its class field hides the accessor TypeORM puts on the prototype, so an entity built with `new Post()` saves a lazy relation assigned to it as `NULL`: when assigning one, build the entity with `repo.create()`, which goes through TypeORM. Decorator-free `EntitySchema` entities work too. Listeners such as `@BeforeInsert()` run for entity instances (`repo.create()`, `new User()`), not plain objects, as in TypeORM.
- **Health.** `typeormCheck({ dataSource?, query? })` in `bunavel/health` runs `query` on the data source (SQL drivers): by default `SELECT 1`, `SELECT 1 FROM DUAL` on Oracle and `SELECT 1 FROM DUMMY` on SAP HANA. TypeORM can't cancel a query, so a ping past its timeout is abandoned and reported down.
- **On Bun.** TypeORM 1.x runs on Bun with its `postgres` driver (`pg`) and, through `BunSqliteDriver`, on bun:sqlite; the same suite runs on both. better-sqlite3 itself loads on Bun 1.4.5 when its native build is present (`bun install` blocks its build script unless trusted), but needs nothing here. Migrations and the TypeORM CLI are unchanged; this module doesn't run them (`migrationsRun` in the options does).

## Mongoose

`bunavel/mongoose` registers Mongoose connections and models as providers: `MongooseModule.forRoot()` opens a connection at boot and closes it on shutdown, `forFeature()` compiles models on it, `@InjectModel()` and `@InjectConnection()` inject them, `@Schema()`, `@Prop()` and `SchemaFactory.createForClass()` build schemas from classes, and a `MongooseTransactionHost` with `@Transactional()` runs a transaction that every query of the connection's models joins, through AsyncLocalStorage, without passing `{ session }`.

```ts
import { Types, type Model } from 'mongoose';
import { Prop, Schema, SchemaFactory } from 'bunavel/mongoose';

@Schema({ timestamps: true })
export class Cat {
  @Prop({ type: String, required: true }) name!: string; // give every @Prop() its type
  @Prop([String]) tags!: string[];
  @Prop({ type: Types.ObjectId, ref: 'Owner' }) owner?: Types.ObjectId;
  greet() {
    return `meow, I am ${this.name}`; // methods, statics and getters come along
  }
}
export const CatSchema = SchemaFactory.createForClass(Cat);

@Module({
  imports: [
    MongooseModule.forRoot(process.env.MONGO_URL!),
    MongooseModule.forRoot(process.env.LOGS_URL!, { connectionName: 'logs' }),
    MongooseModule.forFeature([
      { name: Cat.name, schema: CatSchema },
      { name: Owner.name, schema: OwnerSchema },
    ]),
  ],
  providers: [Shelter],
})
class AppModule {}

class Shelter {
  @InjectModel(Cat.name) private readonly cats!: Model<Cat>; // or: inject(getModelToken(Cat.name))
  @InjectModel(Owner.name) private readonly owners!: Model<Owner>;

  @Transactional()
  async adopt(catId: string, ownerId: string) {
    await this.cats.updateOne({ _id: catId }, { owner: ownerId }); // in the transaction
    await this.owners.updateOne({ _id: ownerId }, { $inc: { cats: 1 } }); // same one
  } // throws? both are rolled back
}
```

- **Registration.** `forRoot(uri, options?)` takes Mongoose's `ConnectOptions` (`dbName`, `serverSelectionTimeoutMS`...) plus `connectionName` (a second connection; inject it with `getConnectionToken(name)`), `retryAttempts` (default 0), `retryDelay` (ms, default 3000), `lazyConnection` (don't wait at boot), `connectionFactory(connection, name)` (plugins, listeners) and `transactionAsyncLocalStorage` (below). `forRootAsync()` takes `useFactory` with `inject` and `imports`, `useClass` or `useExisting` (a `MongooseOptionsFactory` whose `createMongooseOptions(name)` gets the connection's name), returning `{ uri, ...options }`. Connections are global. Two registrations with one name fail boot before either connects.
- **Models.** `forFeature([{ name, schema, collection?, discriminators? }], connectionName?)` compiles each model on the connection and provides it to the module that imports it: `@InjectModel(Cat.name, 'logs')` or `inject(getModelToken(Cat.name, 'logs'))`. Each discriminator is injectable by its own name too (`@InjectModel('Dog')`), from its base model. A model is compiled once per connection: a second import of the same name reuses it, and one with another schema keeps the first, with a process warning.
- **Schemas from classes.** `@Prop(definition)` records a path, `@Schema(options)` the schema options, and `SchemaFactory.createForClass(Cat)` builds the `mongoose.Schema`: `@Prop()` fields of base classes included (a subclass's replaces one of the same name), and the class's methods, statics, getters and setters through `schema.loadClass()`. These are standard decorators, which carry no `design:type`, so every `@Prop()` names its type: `@Prop(String)`, `@Prop({ type: Number, min: 0 })`, `@Prop([String])`, `@Prop({ type: Types.ObjectId, ref: 'Owner' })`, `@Prop(SubSchema)`. An options object without `type` (or the schema's `typeKey`) is refused, since Mongoose would read `required` as a nested path. `@Prop({ type: { street: String } })` makes a single nested subdocument; use `@Prop({ type: Object })` for an untyped one. Type the documents with `HydratedDocument<Cat>`.
- **Lifecycle.** The connection is opened at boot, so a bad URI fails startup naming it (after `retryAttempts` retries; lower `serverSelectionTimeoutMS` to fail sooner), and destroyed on shutdown, which also drops it from `mongoose.connections`. When a connection fails (or its `connectionFactory` throws), the connections the app already opened are destroyed. A `lazyConnection` doesn't wait: if it can't connect it retries in the background every `retryDelay`, with one process warning per outage, until it connects or the app closes; `retryAttempts` doesn't apply to it.
- **Transactions.** `inject(getTransactionHostToken(name?))` (or `@InjectTransactionHost()`) gives the connection's host. `host.withTransaction(fn)` and `@Transactional()` run `fn` in `connection.transaction()`, and `host.session` is its session wherever the call goes. With `transactionAsyncLocalStorage` (the default) the module turns on Mongoose's option of that name, so every query of the connection's models inside the transaction uses the session by itself; it is a setting of the `mongoose` instance, shared by all its connections. A call inside a transaction joins it (`propagation: 'required'`); `'requiresNew'` runs one in a session of its own. MongoDB has no savepoints, so there is no `'nested'`. `{ options }` goes to the driver (read and write concern, read preference) when a transaction starts, and is refused on a call that joins. The driver retries the whole function on a transient error: documents saved in it, including ones loaded or built outside it, are given the transaction's session (a connection plugin), so Mongoose resets them between attempts and the retry writes them again. Keep side effects for `host.afterCommit(fn)`, which runs after the commit, not after an abort (an `abortTransaction()` of your own included); callbacks from an attempt that was retried are dropped. `host.withoutTransaction(fn)` runs `fn` with no session at all: its writes are its own and survive a rollback. Work left running after a transaction (a timer) sees no session. A transaction doesn't start once the call it runs in was aborted, and is aborted instead of committed when the call was aborted by then (`{ cancellable: false }` opts out; see Cancellation). Transactions need a replica set or a sharded cluster (a single-node replica set is enough for development); on a standalone `mongod` they fail with `TransactionsUnsupportedError`. Limits that are MongoDB's or Mongoose's: operations of one transaction must run one at a time (`Promise.all` over its queries, or `Model.create(a, b)`, fails), `Model.collection.*` and `connection.db` go around Mongoose and don't join it, and `estimatedDocumentCount()` can't run in one. Mongoose's AsyncLocalStorage holds one session for every connection, so inside a transaction a query of another connection's model fails with `ClientSession must be from the same MongoClient`: pass it `{ session: null }`.
- **Health.** `mongooseCheck({ connection? })` in `bunavel/health` runs a `ping` command on the connection, cancelled on timeout through the driver's `signal`. It is down while the connection isn't connected.
- **On Bun.** Mongoose 9 and the MongoDB driver run on Bun (they use `node:net` and `node:tls`); the suite runs against MongoDB 8 as a single-node replica set, plus a standalone `mongod` for the transaction error.

## Mail

`bunavel/mail` sends email through Resend or Postmark over `fetch`, or through a transport you write. Templates are [React Email](https://react.email/docs) components. It retries, falls back to another provider, and can send in the background through `@bunavel/queue`. The package has no dependencies of its own. React and React Email are optional peers, imported the first time a message uses `react`, and so is `@bunavel/queue`, imported only when `queue` is configured. Import it from `bunavel/mail`: the root `bunavel` import doesn't load it.

```ts
@Module({
  imports: [
    MailModule.forRoot({
      from: 'Acme <hello@acme.dev>',
      transport: resend({ apiKey: process.env.RESEND_API_KEY! }), // or postmark({ serverToken }), logTransport()
      // transports: [resend({ apiKey }), postmark({ serverToken })], // fallback order
      // retries: 2, timeout: 30_000, queue: {},
    }),
  ],
})
class AppModule {}

class Signup {
  private readonly mailer = inject(Mailer);

  async welcome(user: User) {
    await this.mailer.send({
      to: { name: user.name, address: user.email },
      subject: 'Welcome',
      react: <Welcome name={user.name} url="https://acme.dev/start" />, // props type-checked
      attachments: [{ content: Bun.file('./terms.pdf') }], // filename and type from the file
      tags: { kind: 'welcome' },
    });
  }
}
```

- **Messages.** `from` (default: `forRoot({ from })`), `to`, `cc`, `bcc` and `replyTo` take `'ada@x.dev'`, `'Ada Lovelace <ada@x.dev>'`, `{ name, address }` or a list of them. If you build addresses from user input, pass `{ name: user.name, address: user.email }` rather than the string `` `${name} <${email}>` ``: the object needs no quoting, and a name containing `,` or `<` can't change the recipients. Then `subject`, and a body: `html`, `text`, or `react`. Also `attachments`, `headers` (e.g. `List-Unsubscribe`), `tags` (Resend `tags`, Postmark `Metadata`), and `provider`, an escape hatch keyed by transport name whose fields are merged into that provider's request as is: `provider: { resend: { scheduled_at: 'in 1 hour' }, postmark: { MessageStream: 'broadcast', Tag: 'welcome' } }`. Attachment `content` is a string (UTF-8 text, or base64 with `encoding: 'base64'`), a `Uint8Array`, an `ArrayBuffer` or a `Blob`, including `Bun.file()`. `filename` defaults to the file's base name and `contentType` to its type. `contentId: 'logo'` makes it inline (`<img src="cid:logo">`).
- **Validation.** Every message is checked before anything is sent, and all its problems are reported in one `MailValidationError`: `Invalid mail message: to: no recipients; subject: required`. The checks: there must be a sender, a recipient, a subject and a body. Addresses must look like addresses. A comma-separated string is refused (pass an array), and so is an unquoted display name containing `,`, `;` or `@`, because `'a@x.dev, Bob <b@y.dev>'` would otherwise read as one recipient named `a@x.dev, Bob`. Quote such names: `'"Acme, Inc." <hello@acme.dev>'`. Header names must be valid and must not be From, To, Subject and the like, which have their own fields. `react` and `html` can't both be given. Attachment fields are checked too. A line break or control character in a subject, address, display name, header, filename or tag is refused, so user input can't inject a `Bcc:` header. That covers CR, LF and the other C0 controls, DEL, the C1 controls (U+0080 to U+009F, NEL included), and U+2028 and U+2029. An `idempotencyKey` must be 1 to 200 visible ASCII characters with no spaces; Resend allows 256, and the rest is room for batch suffixes. Transports add their provider's limits: Resend allows at most 50 `to` recipients, and its tag names and values may only contain ASCII letters, digits, `_` and `-`. Postmark allows 50 recipients in all and 10 MB per message. `mailer.prepare(message)` validates and renders without sending, for previews.
- **Templates.** `react` takes an element (`<Welcome name="Ada" />`), which is rendered with React Email's `render()`. The plain-text part comes from `toPlainText()` unless you pass `text`. Elements marked `data-skip-in-text` stay out of the text. In a `.ts` file, or to keep React unloaded until send time, use `template(Welcome, { name: 'Ada' })`: the props are checked against the component's, so a missing, misspelled or mistyped prop is a compile error. `forRoot({ render: { pretty: true, plainText: false } })` pretty-prints the HTML and turns off the generated text. Install React Email as its docs say: `bun add react-email react react-dom` and `bun add -d @types/react`. Rendering imports `react-email`, or `@react-email/render` if that is all you have. If neither is installed, it fails with a `MailError` that names the packages to install. Bun compiles `.tsx` out of the box. Set `"jsx": "react-jsx"` in `tsconfig.json` so `tsc` accepts it (Bun reads the same setting; `jsxImportSource` defaults to `react`). For React Email's preview server, add `"email:dev": "email dev --dir src/emails"` to your scripts and `bun add -d @react-email/ui`. It serves on port 3000 by default (`--port 3001`). Give templates `Welcome.PreviewProps = { ... }` for the preview.
- **Transports.** `resend({ apiKey })` uses `POST /emails` and `/emails/batch`. `postmark({ serverToken, messageStream? })` uses `POST /email` and `/email/batch`. Both run on `fetch` and accept `baseUrl` and `fetch` options. `testTransport()` is an in-memory outbox (see **Testing**). `logTransport()` prints one line per message and sends nothing, for development. Give a transport a `name` to use two of one kind. A transport is any object with a `name` and `send(message, { signal, idempotencyKey, attempt })`, optionally `idempotent` (the provider deduplicates by `idempotencyKey`; default false), `idempotencyWindow` (how long it remembers keys, in ms), `sendBatch`, `batchLimit`, `supportsBatch`, `validate` and `close`. `send` receives the validated, rendered message (`PreparedMessage`: parsed addresses, final html and text, attachment bytes). It resolves with `{ id }`, or throws a `MailTransportError` that says whether the failure is `retryable` and whether the message might have gone out anyway (`delivery`). Any other error it throws is treated as a network failure. `httpError(name, res, body)` classifies an HTTP error the usual way.
- **Errors.** Each `MailTransportError` carries `transport`, `status`, `code` (Resend's error `name`, Postmark's `ErrorCode`), `providerMessage`, `retryable`, `delivery` and `retryAfter`. `send()` rejects with `MailSendError` when every attempt failed. Its `transport`, `status`, `code` and `providerMessage` come from the last failure, and `failures` lists every attempt. `permanent` is true when none of the failures was retryable. `retrySafe` is false when an attempt may have been delivered by a transport without idempotency keys, so sending the message again could deliver it twice. Example: `Mail not sent: resend: HTTP 422 invalid_parameter: Invalid 'to' field.`
- **Retries.** A failure is retried on the same transport when it is retryable: HTTP 408, 409 (Resend's `concurrent_idempotent_requests` and `resource_locked` only), 425, 429 (except Resend's daily and monthly quota errors), 5xx, a network error or a timeout. Other 4xx errors aren't retried. `retries: 2` is the default (3 attempts per transport), or pass `{ retries, minDelay: 250, maxDelay: 5000, maxRetryAfter: 30_000 }`. The delay is exponential backoff with jitter, unless the provider sent `Retry-After` (seconds or an HTTP date), which is honored as given. If `Retry-After` asks for more than `maxRetryAfter`, the transport isn't retried and the next one is tried. Every attempt of one message sends the same idempotency key (Resend's `Idempotency-Key`, valid for 24 hours), so a retry after a lost response is not delivered twice. The key is a random UUID per `send()`; pass `{ idempotencyKey: 'order-42-receipt' }` to tie it to your own operation.
- **Possibly lost or possibly duplicated.** A timeout, a dropped connection, a 500 or one of Resend's idempotency conflicts (409 `concurrent_idempotent_requests` or `invalid_idempotent_request`) has an unknown outcome (`delivery: 'unknown'`): the provider may have accepted the message. A transport marked `idempotent` (Resend; `testTransport()` and `logTransport()` too) retries anyway, since the provider deduplicates by the key. A transport without idempotency keys (Postmark, which documents none, and custom transports unless they set `idempotent: true`) is not retried after such a failure. The send rejects with `delivery: 'unknown'` and `retrySafe: false`, so the message may have been lost, but it can't arrive twice. Against a server that accepts each request but answers after the timeout, `send()` delivers one copy, not three. `retryUnknown: true` chooses duplicates over loss: it retries these failures on every transport, and in the queue too.
- **Fallback.** With `transports: [a, b]`, `b` is tried once `a` has failed and used up its retries, but only if `a` surely didn't accept the message (`delivery: 'not_sent'`): a 4xx rejection, a 429, a 503, or a connection that was never made. If an attempt may have been accepted (a timeout, a dropped connection, a 500, a Resend idempotency conflict), the send stops there and rejects, because sending through `b` too could deliver the message twice. `fallbackOnUnknown: true` falls back on those as well, for when a duplicate is better than no mail.
- **Timeouts and cancellation.** `timeout` (default 30 s; 0 for none) bounds each attempt through an `AbortSignal` passed to `fetch`, and the Mailer also races the attempt, so a transport that ignores the signal still times out. A timed-out attempt counts as retryable with `delivery: 'unknown'`. `send(msg, { timeout, signal })` overrides the timeout per send. Aborting `signal` stops the send, including its retries and fallback, and rejects with the signal's reason.
- **Batches.** `sendBatch(messages)` validates every message before sending any. Then it uses each transport's batch endpoint, in chunks of its limit: Resend takes 100 per request, without attachments, which its batch endpoint doesn't support (messages with `scheduled_at` also go one by one), and Postmark takes 500. Messages a batch can't carry are sent one by one. A failed batch request retries and falls back as a whole, under the same rules as one message: an unknown outcome on Postmark isn't retried, so a timed-out batch is one request, not one per retry. A message the provider refused on its own inside a successful batch (Postmark's per-message `ErrorCode`, such as 406 for an inactive recipient) definitely wasn't sent, so it alone is sent to the next transport, one by one. It resolves with one `SendResult` per message, in order. If any message failed (Postmark reports refusals per message inside a 200), it rejects with `MailBatchError`, whose `results` holds every outcome and whose `failed` lists `{ index, error }`.
- **Background sending.** `MailModule.forRoot({ ..., queue: {} })` (or `queue: true`) registers a BullMQ queue named `mail` (`queue: { name, configKey }`) with `QueueModule`, plus a built-in processor. Your app imports `QueueModule.forRoot()` for the connection. `await mailer.queue(message, { jobOptions: { delay: 60_000 } })` validates the message, renders its template and reads its attachments right away. A bad message fails in the caller, and the job stores only final html, text and base64 attachments, never a React element, so workers don't need your components. It resolves with `{ jobId, idempotencyKey }`. The worker sends with the same retries and fallback. Jobs default to `attempts: 5` with exponential backoff from 30 s (`queue.defaultJobOptions` merges over that), to ride out longer outages. A permanent failure (a 4xx) fails the job at once with `UnrecoverableError`. The idempotency key is stored in the job, so BullMQ retries reuse it. A job whose outcome is unknown on a transport without idempotency keys isn't retried by BullMQ either. It fails with `UnrecoverableError: Mail delivery unknown, not retried so it can't arrive twice ...`, because with the default 5 attempts and Mailer retries, one slow Postmark request could otherwise become many copies. `retryUnknown: true` lets BullMQ retry it. On Resend, a BullMQ retry after an unknown outcome is safe only while Resend still remembers the key, which is [24 hours](https://resend.com/docs/dashboard/emails/idempotency-keys). So the processor records when the first unknown outcome happened, and on which transport, in the job's data (`unknownAt`, `unknownTransport`). That survives `job.retry()` and later failures of another kind. Once the time is within a tenth of the transport's `idempotencyWindow` of running out (at most an hour), the processor fails the job instead of retrying (`idempotency key has expired`). The default backoff (30 s, doubling, 5 attempts) stays far below that window. Keep custom `backoff` and `attempts` well under 23 hours in total. Later attempts of such a job stay on the transport that had the unknown outcome, unless `fallbackOnUnknown` is set. They never fall back, even if that transport later answers with a definite 4xx: the mail is dropped rather than risk a duplicate. Otherwise, with `transports: [resend, postmark]`, a timeout on Resend followed by 503s on the next attempt would send through Postmark a message Resend may already have delivered. When a job is aborted (`worker.cancelJob()`) during a request on a transport without idempotency keys, its outcome is also unknown, and the job fails without retries. A job that stalls is different: if its worker dies mid-request, BullMQ runs it again with no record of the request in flight, so on a transport without idempotency keys a stalled job can be sent twice. Set the processor's `lockDuration` (`queue: { processor: { lockDuration } }`) above `timeout` × (`retries` + 1) plus the backoff delays, so a busy worker isn't taken for a dead one. Job data is validated in the worker, and a malformed job fails without retries. `queue.processor` passes BullMQ worker options (`concurrency`, `limiter`).
- **Queued attachments are capped, not refused.** They're base64-encoded into the job, which lives in Redis: about 4/3 of their size, copied on every retry and kept per `removeOnComplete`. So `queue.maxAttachmentBytes` caps their total size before encoding, at 1 MiB by default. `mailer.queue()` rejects anything larger with a `MailValidationError` saying so. For large files, store them (e.g. `bunavel/storage`) and link to them, or `send()` directly. Refusing every attachment would have been simpler, but small receipts and invoices are the common case.
- **Without the queue.** `mailer.queue()` without `queue` configured rejects with `mailer.queue() needs a queue: MailModule.forRoot({ ..., queue: {} })...`. A `queue` option without `@bunavel/queue` installed fails at boot with `MailModule: queue needs @bunavel/queue (bun add @bunavel/queue)`.
- **Config.** `forRootAsync({ imports, inject, useFactory, queue })` follows the other modules: the factory returns the Mailer's options, while `queue` stays outside it because the queue is registered before the factory runs. `MailModule` is global. `forRoot()` validates its options when called, so a bad `from` or a duplicate transport name fails right there. `new Mailer({ transport })` works outside DI, for scripts. Transports with `close()` are closed on app shutdown.
- **Testing.** `testTransport()` records every accepted message fully rendered (html and text from templates, attachment bytes) with its id and idempotency key. It has `sent`, `last`, `to(address)`, `calls` and `clear()`. `failNext(error)` makes the next call fail, for testing retries and fallback. Pass it as the transport, or override `MAIL_OPTIONS` in a testing module.

  ```ts
  const outbox = testTransport();
  MailModule.forRoot({ from: 'app@acme.dev', transport: outbox });
  // ... trigger the signup
  expect(outbox.last?.subject).toBe('Welcome');
  expect(outbox.to('ada@x.dev')[0]?.text).toContain('Welcome, Ada');
  ```

- **Bring your own transport.** These sketches haven't been tested, and neither library is a dependency. [email-sdk](https://github.com/opencoredev/email-sdk) routes one `send()` across many providers. Its telemetry is on by default, which is one reason it isn't used here: pass `telemetry: false`. It retries on its own, so set `retries: 0` on the Mailer. For SMTP, wrap [Nodemailer](https://nodemailer.com/):

  ```ts
  import { formatAddress, type Address, type MailTransport } from 'bunavel/mail';

  const sdk = createEmailClient({ adapters: [ses({ ... })], telemetry: false }); // @opencoredev/email-sdk
  const emailSdk: MailTransport = {
    name: 'email-sdk',
    async send(m) {
      const r = await sdk.send({ from: formatAddress(m.from), to: m.to.map(formatAddress), subject: m.subject, html: m.html, text: m.text });
      return { id: r.id };
    },
  };

  const smtp = nodemailer.createTransport({ host: 'smtp.example.com', port: 587, auth: { user, pass } });
  const nodemailerTransport: MailTransport = {
    name: 'smtp',
    async send(m) {
      const list = (a: readonly Address[]) => a.map(formatAddress);
      const info = await smtp.sendMail({
        from: formatAddress(m.from), to: list(m.to), cc: list(m.cc), bcc: list(m.bcc), replyTo: list(m.replyTo),
        subject: m.subject, html: m.html, text: m.text, headers: m.headers,
        attachments: m.attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.content), contentType: a.contentType, cid: a.contentId })),
      });
      return { id: info.messageId };
    },
    close: () => smtp.close(),
  };
  ```

  An SMTP failure from Nodemailer isn't a `MailTransportError`, so the Mailer treats it as a network error with an unknown outcome. Custom transports are not `idempotent` by default and SMTP has no idempotency key, so such a failure is neither retried nor sent through another transport unless `retryUnknown` or `fallbackOnUnknown` is set. To classify its errors (for example, an SMTP 4xx reply that surely wasn't delivered), throw `MailTransportError`s from `send`.

## Internationalization

`bunavel/i18n` translates messages in the language of the call: an HTTP request, a microservice message, a WebSocket message, or a job you tell it about. Catalogs are JSON or YAML files read at boot with Bun's file APIs (or an object in memory), messages use an ICU subset (plural, select, number, date) compiled once, and keys can be typed from a generated `.d.ts`.

```ts
@Module({
  imports: [
    I18nModule.forRoot({
      fallbackLanguage: 'en',
      loader: new FileLoader({ path: 'locales', watch: process.env.NODE_ENV !== 'production' }),
      // or translations: { en: { greeting: 'Hello, {name}!' }, fr: { ... } },
      resolvers: [new QueryResolver(['lang']), new UserResolver(), new CookieResolver(), new AcceptLanguageResolver()],
      typesOutputPath: 'src/i18n.generated.d.ts',
      validation: true, // translate validation errors
    }),
  ],
})
class AppModule {}

class Orders {
  private readonly i18n = inject(I18nService);

  confirm(count: number) {
    // No language passed: the current call's.
    return this.i18n.t('orders.confirmed', { args: { count } });
  }
}

@Get('/hello')
hello(ctx: Ctx<'/hello'>) {
  return i18n(ctx).t('greeting', { args: { name: 'Ada' } });
}
```

```yaml
# locales/en/orders.yaml (keys under `orders.`)
confirmed: '{count, plural, =0 {No order confirmed} one {# order confirmed} other {# orders confirmed}}'
total: 'Total: {amount, number, currency/EUR}, due {due, date, long}'
```

- **Catalogs.** `new FileLoader({ path })` scans the directory with `Bun.Glob` for `.json`, `.yaml` and `.yml` files, reads them with `Bun.file` and parses YAML with `Bun.YAML`. `locales/<lang>.json` holds a language's root keys; `locales/<lang>/<ns>.json` puts its keys under the namespace `ns` (`t('orders.total')`), and nested directories nest further (`locales/en/admin/users.json` is `admin.users.*`). A namespace file is merged over the root file's keys of the same name. Keys nest (`t('nested.deep.key')`); arrays are indexed (`list.0`), and numbers and booleans become text. Catalog languages must be valid BCP 47 tags and are kept canonical (`en_US` loads as `en-US`); a file that doesn't parse (a cyclic YAML alias included), a message that doesn't compile, an unknown style or currency, or an invalid tag fails boot with the file, key or tag in the message. A key defined twice (`'a.b'` and `a: { b }`) warns. Files and directories named `__proto__`, `constructor` or `prototype` are skipped. `translations: { en: {...} }` keeps catalogs in memory instead; a loader is anything with `load()` (and optionally `watch(onChange)`).
- **Reloading.** `watch: true` reloads on changes to the directory (a recursive `fs.watch`, debounced by `debounceMs`, 50 ms), directories renamed into place included; it starts once the app booted, and a watcher that breaks is logged and restarted. A reload compiles everything before swapping the catalogs in whole, so a request sees the old or the new set, never half of each. A change that doesn't parse keeps the old catalogs and logs why. `inject(I18nService).reload()` reloads on demand and throws on failure.
- **Resolving the language.** The first time something in a call translates, the resolvers run in order and the first candidate that matches a catalog wins; the result is kept for the rest of the call, so ten `t()` calls resolve once (a GraphQL request resolves once for all its field resolvers and DataLoader batches), and a route that never translates runs no resolver at all. `new QueryResolver(['lang'])` reads the query (on a WebSocket message, the upgrade URL's). `new AcceptLanguageResolver()` orders the header's languages by q-value (`fr-CH, fr;q=0.9, en;q=0.8`). `new HeaderResolver('x-lang')` reads a header holding one language (on microservice messages, the transport's headers, such as NATS's). `new CookieResolver('lang')` reads a cookie. `new UserResolver()` reads `ctx.user.locale` (then `language`, `lang`), or `new UserResolver((user) => user.settings.lang)`. A plain function `(ctx) => string | string[] | undefined` is a resolver too, and gets the call's context (`Context`, `RpcContext`, `WsContext`): `(ctx) => ctx instanceof RpcContext ? ctx.data.lang : undefined`. Resolvers are synchronous. A user preference only exists once a guard set `ctx.user`, so a `t()` in a guard before authentication resolves without it. On WebSockets each message is a call: `setLanguage()` in a message handler lasts for that message only.
- **Matching.** Candidates are canonicalized (`en_us` is `en-US`) and tried longest first (`en-GB-oxendict`, then `en-GB`), then through their likely script (`zh-TW` and `zh-HK` reach `zh-Hant`), then the bare language (`en-GB` answers `en`), then a regional variant of it (`pt` answers `pt-BR`). Nothing matching means `fallbackLanguage`. The tag asked for stays the locale numbers and dates are formatted in (`i18n.locale`, `translator.locale`).
- **Fallback chain.** A key missing in the language is looked up in its shorter forms (`zh-Hant-TW`, `zh-Hant`, `zh`), then in `fallbacks[lang]` (`fallbacks: { 'pt-BR': 'pt-PT' }`, keys and steps matched like languages, unknown ones warned about), then in `fallbackLanguage`. A key no language has returns `defaultValue` if given, else `missingKey(key, lang)`, else the key itself. Each fallback and each missing key is warned about once per language and key, unless `NODE_ENV=production` (`warnMissing`, `logger`).
- **Messages.** `{name}` inserts an argument (a missing one renders as `{name}`, so the gap shows). `{count, plural, =0 {none} one {# item} other {# items}}` picks the branch by `=n`, then by `Intl.PluralRules` for the message's language (`zero`, `one`, `two`, `few`, `many`, `other`), with `offset:n` and `#` for the number. `selectordinal` does the same with ordinal rules (`1st`, `2nd`). `{gender, select, female {She} other {They}}` picks by value. `{n, number}` formats through `Intl.NumberFormat` (`integer`, `percent`, `currency/EUR` or `::currency/EUR`, or a name from `formats.number`); `{d, date, long}` and `{d, time, short}` through `Intl.DateTimeFormat` (`short`, `medium`, `long`, `full`, or a name from `formats.date` and `formats.time`), with a `Date`, a timestamp or an ISO string; an argument they can't take (an invalid date) renders as text, with a warning. Numbers and dates use the locale asked for, so `en-GB`'s dates aren't American when its messages come from `en`. Arguments are inserted as given: escaping them for HTML is the caller's job (React Email templates escape what they render). Quoting is ICU's: `''` is an apostrophe and `'{'` a literal brace. Every message is parsed once, at load; a message without placeholders stays a plain string, and Intl formatters are built once per language and style.
- **Without a request.** Outside a call the language is `fallbackLanguage`, unless code runs inside `runInLanguage(lang, fn)` (or `i18n.run(lang, fn)`), which wins everywhere `fn` reaches, awaits included, and nests. Queue jobs run outside the request that added them, so carry the language in the job and decorate the processor: `@UseLanguage((job: Job<{ lang: string }>) => job.data.lang)` runs the method in it. `i18n.translator('fr')` returns `t()` bound to a language, and `i18n.setLanguage(lang)` changes the current call's language for its rest (after loading a profile). `t()`, `currentLanguage()` and `i18n(ctx)` work without injection: inside a call they use that call's app, outside one the newest app that registered I18nModule.
- **Typed keys.** `typesOutputPath` writes a `.d.ts` at boot (and on every reload) that augments `I18nRegister` with every key of every language; `t('nope')` is then a compile error. The file is rewritten only when the keys change, after the new catalogs are in use, never inside the locales directory (symlinks resolved), and not at all under `NODE_ENV=production`; a file that can't be written is a warning, not a failure. It augments `'bunavel/i18n'` (`typesModule` to change it). With in-memory catalogs, augment it by hand: `declare module 'bunavel/i18n' { interface I18nRegister { translations: typeof en } }` types the keys from the object (`KeyPaths<typeof en>`).
- **Validation messages.** With `validation: true`, schema validation errors (HTTP routes, WebSocket and microservice messages, GraphQL arguments) are answered in the call's language. A message that is a key is translated (`z.string().min(3, 'errors.name_short')`), with the issue's fields as arguments (`{minimum}`, `{maximum}`, `{field}`, `{path}`). Otherwise an issue with a `code` (zod's) tries `validation.<code>_<origin|format|expected>` (`validation.too_small_string`), then `validation.<code>` (`validation: { keyPrefix }` changes `validation`), and keeps the library's message when neither exists. Each app's formatter applies to that app's calls only (other apps in the process keep their messages). `setValidationMessageFormatter(fn)` from `bunavel` installs a process-wide one of your own (an app's wins over it; it returns its remover), and the HTTP package doesn't depend on this one.
- **Mail.** A template rendered in a request is rendered in its language (`mailer.queue()` renders when called, so a queued mail too). For another recipient, pass a translator as a prop, `template(Welcome, { t: i18n.translator(user.locale), name })`, or send inside `runInLanguage(user.locale, () => mailer.send(...))`, where `t()` in the component translates to it.

Measured in process (`bun bench/i18n.ts`): `t()` on a plain message runs at about 40 million calls a second, with an interpolated argument 14 million, a plural 10 million and a currency 2.5 million (Intl's own cost). Resolving the language from Accept-Language and translating once adds about 0.4 µs to a request.

## Resilience

`bunavel/resilience` has `ResilienceModule.forRoot()`, `@Retry`, `@Timeout`, `@CircuitBreaker`, `@Bulkhead`, `@Fallback`, `@Resilience(preset)` and `ResilienceService` for policies in code. The decorators wrap the method itself rather than going through an interceptor, so they work on routes, gateway handlers, queue processors and **any provider method**, and a route without them is compiled exactly as before.

```ts
@Module({
  imports: [
    ResilienceModule.forRoot({
      defaults: { timeout: '5s', retry: { attempts: 3 } }, // fill in stages a decorator or preset enables
      presets: {
        carrier: {
          retry: { attempts: 3, backoff: { delay: '200ms' } },
          timeout: '2s',
          circuitBreaker: {
            failureRateThreshold: 50,
            slidingWindow: { type: 'time', size: '30s' },
          },
          bulkhead: { maxConcurrent: 20, maxQueue: 50, queueTimeout: '1s' },
          outboundRateLimit: { limit: 100, interval: '1s', maxWait: '250ms' },
        },
      },
      // mapErrors: true, logger: console, events: true (through bunavel/events when present)
    }),
  ],
})
class AppModule {}

@Controller('/quotes')
class QuotesController {
  private readonly carrier = inject(CarrierClient);

  @Get('/:id')
  @Resilience('carrier') // every stage of the preset; its breaker is shared with other users of 'carrier'
  @Timeout('1.5s') // a decorator wins over the preset for its own stage
  @Fallback('cached')
  async quote(ctx: Ctx<'/:id'>) {
    return this.carrier.quote(ctx.params.id, currentAttempt().signal);
  }

  cached(error: unknown, ctx: Ctx<'/:id'>) {
    return this.cache.get(ctx.params.id); // (error, ...the handler's arguments)
  }
}

class CarrierClient {
  @Retry({ attempts: 4, retryIf: (e) => !(e instanceof InvalidQuote) })
  @CircuitBreaker({
    name: 'carrier-api',
    minimumCalls: 20,
    openDuration: '30s',
  })
  async quote(id: string, signal?: AbortSignal) {
    // `signal` is this attempt's: aborted on timeout, and when the caller's signal aborts.
    return (await fetch(`${this.base}/quotes/${id}`, { signal })).json();
  }
}

// In code: wrap any call, e.g. an outbound fetch.
const policy = inject(ResilienceService).preset('carrier'); // or .create({ retry: {...}, timeout: '1s' }, 'name')
const res = await policy.execute(({ signal, attempt }) => fetch(url, { signal }), {
  source: 'carrier.rates',
  fallback: () => cachedRates,
});
```

**Stage order**, outermost first: **fallback → retry → circuit breaker → outbound rate limit → bulkhead → timeout** → the method:

- Fallback sees everything, including open breakers and full bulkheads.
- Every attempt passes through the breaker, so each one is recorded and an open breaker stops the retries at once. Rejections (`CircuitOpenError`, `BulkheadFullError`, `RateLimitedError`) are never retried.
- The rate limiter counts real outgoing calls, retries included, as the remote side does. It sits outside the bulkhead, so a call waiting for its turn holds no slot.
- Backoff sleeps hold neither a token nor a slot. The timeout is innermost, so it applies **per attempt**, and a timed-out attempt gives its slot back.

| Decorator                       | Options (defaults)                                                                                                                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@Retry()`                      | `attempts` (3, the first included), `backoff` (`delay` 200ms, `factor` 2, `maxDelay` 30s, `jitter` `'full'`, or `'none'` when `factor` is 1; or a function `(attempt, error) => duration`), `retryIf(error, attempt)`, `idempotent` |
| `@Timeout(duration)`            | Per attempt. A bare `@Timeout()` takes the preset's, then `defaults.timeout`, then 5 s.                                                                                                                                             |
| `@CircuitBreaker()`             | `name` (`Class.method`), `failureRateThreshold` (50 %), `minimumCalls` (10), `slidingWindow` (`{ type: 'count', size: 20 }` or `{ type: 'time', size: '30s' }`), `openDuration` (30s), `halfOpenMaxCalls` (1), `recordIf(error)`    |
| `@Bulkhead()`                   | `name` (`Class.method`), `maxConcurrent` (10), `maxQueue` (0), `queueTimeout` (none)                                                                                                                                                |
| `@Fallback(method \| fn, opts)` | A method of the same class or a function, called as `(error, ...args)`; `handleIf(error)`                                                                                                                                           |
| `@Resilience(preset)`           | Every stage of a preset, `outboundRateLimit` (`limit` per `interval`, `maxWait` 0) included                                                                                                                                         |

- **Durations** are ms or strings: `'200ms'`, `'1.5s'`, `'30s'`, `'5m'`. Bad options throw where they are written (the decorator, `forRoot()`, `create()`), and an unknown preset or a missing fallback method fails boot.
- **Resolution is per stage:** the method's decorator, else the class's, else the preset; `defaults` fill in fields but never turn a stage on. `@Retry(false)`, `@Timeout(false)`... turn off a stage a class or preset sets. The decorators also go on a controller, gateway or processor class, where they apply to every route, `@SubscribeMessage` and `@Process` handler. On a class with no handlers they throw: decorate methods there.
- **Retry rules.** On HTTP, only GET, HEAD and OPTIONS are retried; `@Retry({ idempotent: true })` (or a preset's) opts another method in. On gateway and queue handlers only a decorator's retry runs, not a preset's (BullMQ has its own `attempts`). Provider methods and policies always retry, so wrap only what is safe to repeat. Client errors (4xx, from `status` or `statusCode`) aren't retried and don't count against the breaker, except 408 and 429, which are pushback. Timeouts count as failures. The caller aborting (client disconnect, job cancelled) stops everything and counts as nothing. On a route, only the handler runs again: guards, middleware, validation and interceptors run once per request. A retried route must read the body with `ctx.readBody()` or `ctx.formData()`, which cache it; `ctx.req.json()` consumes it on the first attempt. A handler that read `ctx.req` itself isn't retried: its first error is answered, and a warning is logged once. `@Retry` on a route that will never retry (POST without `idempotent`) logs a warning at boot.
- **Breakers** are lazy (no timers): an open breaker turns half-open on the first call after `openDuration`. It then admits `halfOpenMaxCalls` probes. Any failure reopens it, and that many successes close it with an empty window. A probe that never settles keeps it half-open, so pair a breaker with a timeout. A `recordIf` that throws counts the call as a failure. A count window smaller than `minimumCalls` throws, since the breaker could never open. A time window slides in tenths of its size. `retryOnResult(result, attempt)` (policies and presets only) retries on a returned value, such as a 503 `Response`.

**Attempt signal.** AsyncLocalStorage carries only the current call (see Cancellation), not the attempt, so the attempt reaches the method in two ways, with no change for callers:

1. `currentAttempt()` returns `{ signal, attempt, source }`. Call it synchronously at the top of the method, before any `await`, as with `inject()` in a constructor; after an await it throws. Works everywhere, routes included.
2. **The signal slot.** If the call's last argument is an `AbortSignal` (`fetch(id, signal)`), or for a queue handler the job's signal (`(job, token, signal)`), the method receives the attempt's signal in that slot instead. It is aborted on timeout (with the `TimeoutError` as reason) and when the caller's signal aborts. A caller that passes no signal is unaffected. On routes, `ctx.signal` (the request's) is the parent of every attempt's signal. A resilient method doesn't start, retry or fall back once the call it runs in was aborted, and a `@Timeout` on a handler (route, message handler or resolver) that gives up with no `@Fallback` answering aborts its `ctx.signal`: the handler's invocation, not the whole call, so an interceptor that catches the error (and calls `next()` again) or a filter runs in a live call. Under a `@Retry`, each attempt has its own: a timed-out attempt is aborted while the next one runs. These signals (and their `AbortController`s) are only built when something reads them or a timeout fires. Run outside the call (`@Transactional({ cancellable: false })`), the handler isn't stopped, but the call still waits for it. On a service method the handler calls, even one given `ctx`, a timeout fails that method only.

TC39 decorators have no parameter decorators, so there is no `@Signal()` argument, and an injectable `ResilienceContext` can't tell concurrent calls apart without ALS. The attempt's `AbortController` is made only when something reads its signal; until then a timeout costs one timer.

**Errors.** Typed for any caller, and mapped for HTTP through the app's error mapping (they reach filters as the mapped `HttpException`, with the original as `cause`). `mapErrors: false` turns that off, and `app.mapErrors(resilienceErrors())` adds it by hand. Gateways get an `exception` event with the same message.

| Error               | `code`          | HTTP | Header        |
| ------------------- | --------------- | ---- | ------------- |
| `TimeoutError`      | `TIMEOUT`       | 504  |               |
| `CircuitOpenError`  | `CIRCUIT_OPEN`  | 503  | `Retry-After` |
| `BulkheadFullError` | `BULKHEAD_FULL` | 503  |               |
| `RateLimitedError`  | `RATE_LIMITED`  | 503  | `Retry-After` |

`Retry-After` is in whole seconds, at least 1, as the throttler sends it. An outbound rate limit answers 503, not the throttler's 429: the client didn't send too many requests, the server ran out of budget for a dependency. Bodies are `{ statusCode, message, code }`. All of them extend `ResilienceError` (`code`, `policy`, `source`), with `timeoutMs`, `retryAfterMs`, or `reason`/`active`/`queued`.

- **Observability.** `service.onEvent(listener)` receives every event (`retry`, `timeout`, `circuit-open`, `circuit-half-open`, `circuit-closed`, `circuit-rejected`, `bulkhead-rejected`, `rate-limited`, `fallback`) with `type`, `policy`, `source` and the details (`attempt`, `delayMs`, `retryAfterMs`...). With `EventsModule` in the app, they are also emitted as `resilience.<type>` (`@OnEvent('resilience.circuit-open')`). `@bunavel/events` is an optional peer, loaded only if installed. The logger (default: the console; `logger: false`) logs breaker transitions, with openings as warnings. `service.circuitBreakers()` lists breakers with `state`, `await stats()` (calls, failures, failure rate, `retryAfterMs`), `trip()` and `reset()`. `bulkheads()` and `rateLimiters()` list the others.
- **State** is per process and per app. Two apps in one process (tests) don't share breakers. A breaker store is pluggable (`forRoot({ store })`, `CircuitBreakerStore`). Its methods may return promises and it owns the state machine, so a shared Redis store (one Lua script per method) can be added without API changes. Only the in-memory store exists today. Bulkheads and rate limiters are in-process.
- **Inheritance.** A subclass inherits decorated methods. Class-level decorators merge down the chain, and the nearest class wins per stage. An override replaces the method together with its decorators: decorate the override again, or call `super.method()`, which runs through the parent's policies, with state of its own (names and sources use the declaring class, so a one-slot bulkhead on both doesn't deadlock). Class-level decorators are the exception: at boot they also wrap a subclass's own handlers and handlers it overrides without decorators. Two classes with the same name get `Name#2` in sources and state names; the numbering follows the order classes are first resolved (provider order), so give same-named classes an explicit `name` (`@CircuitBreaker({ name })`, `@Bulkhead({ name })`) when metrics or `circuitBreaker(name)` lookups depend on it. When an override calls `super.method()` before its first `await` (`return super.x(ctx)`), the class-level layer runs once, in the outer call, and the inner call keeps only its own method decorators. A super call made after an `await` can't be tied to the outer call without AsyncLocalStorage, so the class layer runs twice (a class `@Retry({ attempts: 3 })` gives up to 9 runs): call super before awaiting, or put the decorators on the methods instead of the class. Stacked decorators make one wrapper. Applying the same decorator twice, or using one on a static method, throws. Name clash: `@Timeout` also exists in `bunavel/schedule`, so alias one of them if a file needs both.
- **Outside DI** (`new Service()`, scripts), the decorators work with their own options and a default `ResilienceService`. Presets need the module. Inherited class-level decorators reach a subclass's new handlers only in an app (they are wrapped at boot).
- **Testing.** `breaker.trip()` opens a breaker without producing failures. bun's `jest.useFakeTimers()` moves `Date.now()` too, so open durations and time windows can be stepped through with `jest.advanceTimersByTime()`. To change presets in a test, import `ResilienceModule.forRoot()` with the test's own options.
- **Cost** (in-process `app.handle()`, Apple M2 Max, Bun 1.4.5): a plain async route takes about 0.9 µs. `@Retry` adds about 0.4 µs. `@Timeout`, or retry, timeout and breaker stacked, add about 0.8 µs. A preset with all five stages adds about 0.9 µs. Routes without decorators are unchanged: sync ones stay promise-free.

## Logging

`bunavel/logger` is a structured logger with no dependencies: levels, child loggers, JSON or pretty output through a buffered `Bun.stdout.writer()` (a Bun `FileSink`), redaction, request ids and access logs. `LoggerModule` is global; bunavel's own packages log through it once it's imported.

```ts
@Module({
  imports: [
    LoggerModule.forRoot({
      level: 'info', // default: LOG_LEVEL, else 'info'
      format: 'auto', // pretty when the destination is a TTY, or stdout/stderr outside production; JSON otherwise
      base: { service: 'billing' }, // on every line
      redact: ['user.ssn', '*.pin'], // added to the defaults (see below)
    }),
  ],
})
class AppModule {}

class UsersService {
  @InjectLogger() private readonly log!: Logger; // context: 'UsersService'
  private readonly audit = inject(Logger).child({ context: 'audit', tenant: 't1' });

  create(dto: CreateUser) {
    this.log.info('creating user', { email: dto.email }); // console style
    this.log.info({ email: dto.email }, 'creating user'); // pino style
    this.log.error('create failed', error); // an Error becomes `err`
  }
}
```

`forRootAsync({ imports, inject, useFactory })` takes the options from a factory. Without `LoggerModule`, `@InjectLogger()` falls back to a default logger on stdout, and `Logger.create(options)` makes one outside any module (scripts).

**Levels.** `trace`, `debug`, `info`, `warn`, `error`, `fatal` and `silent`. A call below the level returns after one comparison, without reading its arguments: it costs about what allocating them does. The methods are bound to their logger, so `promise.catch(log.error)` and `const { info } = log` work. `logger.level = 'debug'` changes it at runtime for every logger of the module; `fatal()` writes and then flushes synchronously.

**Output.** JSON is one object per line with keys in a stable order: `time` (ISO, or epoch ms with `timestamp: 'epoch'`; wall time re-taken from the system clock every second, durations from the monotonic one), `level`, `context`, `msg`, then `requestId`, `traceId`/`spanId` when tracing, the base fields and bindings, the call's fields, the line's own, and `err` last as `{ type, message, stack, code, cause, errors }`. Pretty output has local times, coloured levels (on when the destination is a terminal; off with `NO_COLOR` or `colors: false`), `[context]`, `key=value` fields, objects through `Bun.inspect`, and errors with their stacks, causes and an AggregateError's errors. Values that break naive loggers are handled: circular references (`[Circular]`), BigInt, binary data (`[Buffer 1024 bytes: 68656c…]`, never the payload), Maps, Sets, Dates, getters that throw, `toJSON`, cause cycles. Strings longer than `limits.maxStringLength` (10 000) are cut with a note, arrays past `maxArrayLength` (100) and objects past `maxKeys` (100) are summarized, and nesting stops at `maxDepth` (8). `serializers` maps a key to a function (`user: (u) => ({ id: u.id })`); `req` (a Request or a Context) and `res` (a Response) have built-in ones. A field or binding named after one of the keys every line writes (`time`, `level`, `msg`, `context`, `err`, `requestId`, `traceId`, `spanId`) is written with a leading underscore (`_level`), and so is a binding or assigned field that one of the line's own fields (an access line's `path`, `status`...) also names: the line's own wins, the other is kept as `_path`. JSON and pretty output alike never have a key twice; a `context` binding in `child()` sets the context, as above.

**Buffering.** Lines are written in batches, every `buffer.flushInterval` ms (50) or `buffer.size` characters (64 KiB). While the destination is slow (a full pipe), lines collect up to `buffer.maxBuffered` (8 MiB) and past that are dropped, counted (`logger.stats`) and reported by a line once it catches up, so memory stays bounded. The logger never throws into the app: a failing destination or serializer costs the line, nothing else. Everything buffered is written on `app.close()` (after every other shutdown hook, so their lines are kept too; a destination that takes nothing for 2 s doesn't hold the close up: what it holds counts as dropped and the rest is written synchronously where there is a file descriptor), on `process.exit()` (synchronously, from the exit hook, waiting up to 2 s for a full pipe; a batch the FileSink still held is written again, so its first bytes may appear twice rather than be lost), and before `fatal()` returns. A process killed outright (SIGKILL, the OOM killer) runs no hook: up to one flush interval of lines (50 ms by default) can be lost; lower `buffer.flushInterval`, or `buffer: false`, to narrow that. `buffer: false` writes each line at once (lines waiting behind a slow write are still bounded by `maxBuffered`'s default).

**Destinations.** `'stdout'` (default), `'stderr'`, `{ path }` (appended, closed on shutdown), anything with `write(chunk)` (a Node stream, your own object), or another logger: a pino-like one (it has `child()` and `levels`) gets `(fields, msg)` and does its own formatting and transport, and a console-like one gets the formatted line.

**Request ids.** Every HTTP request, microservice message, queue job and scheduled run gets a request id: a valid incoming id (`x-request-id`, the same check as `requestId()`), the parent call's, or a new time-ordered UUIDv7 (made per millisecond, cheaper than `Bun.randomUUIDv7()` per request). Incoming ids are used for microservice messages and jobs; for HTTP requests only with `requestId: { trustIncoming: true }` (behind a proxy or gateway that assigns them: reading a request header makes Bun build the request's headers, about 8% of a minimal route's throughput, and at an edge clients shouldn't pick ids that land in your logs). The id is `ctx.requestId`, sent on outgoing calls, sent back on HTTP responses with `echo: true`, and on every line logged while the call runs, including in services several awaits deep: the call rides on the request's own call scope, so a line costs one AsyncLocalStorage read and the request no extra one. CQRS handlers and events inherit the id of the call that dispatched them. `logger.assign({ userId })` adds fields to the rest of the request's (message's, job's) lines, from inside a nested call too (a span, a CQRS handler): it writes to the call and every call above it, up to the request's own, so the access line carries them. A guard is a good place; outside a call it returns false. `requestId: { header, trustIncoming, validate, generate, echo }` configures it (with `echo`, responses are sent as copies with the header: a body in memory (a string, bytes) is cloned, keeping its content type and leaving the original reusable; a file body (`Bun.file()`, a slice) is sent as Bun would, without the header, since Bun answers a slice with an implicit 206 only while the headers are untouched; a stream body is moved over rather than teed, so a Response with a stream body can be sent once: create one per request); `requestId: false` leaves ids to the `requestId()` middleware. Where that middleware is used, its own options decide the id, and it sets it on both the Context and the logger's call, so the lines, the access line and the response agree.

**Access logs.** One line per call when it ends. HTTP: `GET /users/7 200 3.12ms` with `method`, `path` (rebuilt from the route template and its params, so the request URL isn't built), `route` (the template), `status`, `durationMs` (from `Bun.nanoseconds()`), and with `accessLog: { http: { bytes: true, userAgent: true } }` the size when the response has a Content-Length and the user agent (which reads the request headers); 5xx is `error` (with the error), 4xx `warn`. With a JSON destination the line is written straight from these values, without a record or a sanitizing pass (the path and user agent are still cut and redacted). `/health`, `/health/*`, `/metrics` and `/favicon.ico` are skipped (`http.skip` takes paths, `prefix/*` and RegExps). Microservice requests (`TCP sum ok in 1.2ms`) and queue jobs (`emails/send failed in 30ms`, with the error) are logged too; microservice events, scheduled runs and CQRS handlers are opt-in (`accessLog: { events: true, schedule: true, cqrs: true }`, each with a `level`; `level: 'silent'` turns that one off). `accessLog: false` turns all off. A job BullMQ moves by throwing (`DelayedError`, `RateLimitError`, `WaitingChildrenError`) is logged as `deferred`, not failed. Every 404 gets one too, wherever it is answered. Static files served from JavaScript (`useStaticAssets()` with `native: false`, or under app middleware) get access lines like routes, as does the redirect from their bare prefix; files Bun serves natively (`native: true`, HTML pages) never reach JavaScript, so they have none. An observed handler (CQRS, a job, a scheduled run) that returns a lazy thenable, such as a query builder that runs only when awaited, has it awaited at once, so the call ends when the work does: the work runs even if the caller never awaits it.

**Redaction.** On by default, with health checks' patterns (now in core and shared): any key that names a secret (`password`, `apiKey`, `x-auth-token`, `AWSAccessKeyId`, `authorization`, `cookie`...; any key ending in `key` is one, `key`, `appKey`, `AccountKey` and `consumer_key` included, except known data keys: `cacheKey`, `sortKey`, `partitionKey`, `primaryKey`, `foreignKey`, `idempotencyKey`, `routingKey`, `publicKey`, `keyId` and a few more), the paths `req.headers.authorization`, `req.headers.cookie`, `req.headers["x-api-key"]`, `req.headers["proxy-authorization"]` and `res.headers["set-cookie"]`, plus your `redact` paths (dots, brackets, `*` for any key at one level); and in messages, error texts and string field values, a URL's userinfo (`postgres://[redacted]@db:5432`, the host kept), `user:password@host`, bearer and basic credentials, JWTs and `secret=...` pairs, query values included (the `req` serializer's `url` keeps its query with secret values redacted). Strings are cut to `limits.maxStringLength` before they are scanned, so a huge message can't stall the event loop. The HTTP access line, written without a record on JSON output, has its path and user agent redacted the same way. `redact: { paths, keys, messages, censor }` tunes it; `redact: false` turns it off. Short texts found to hold no credential are remembered (as copies, so no larger string is kept alive), which makes repeated messages and values cheap; a text with a credential is never kept. Values shaped like well-known credentials are redacted wherever they appear, in fields, messages and health texts: Stripe keys (`sk_live_`, `sk_test_`), Anthropic and OpenAI keys (`sk-ant-`, `sk-proj-`), GitHub and GitLab tokens (`ghp_`, `gho_`, `github_pat_`, `glpat-`), npm tokens (`npm_`), AWS access key ids (`AKIA`, `ASIA`), Slack tokens (`xoxb-`...), Google API keys (`AIza`), Azure SAS signatures (`sig=`, `SharedAccessSignature=`), JWTs, and PEM and PGP private key blocks (to the end of the text when the END line is missing). A string longer than the limit is scanned 256 characters past its cut before it is cut, so a credential the cut would split leaves no part behind; `passphrase` and `passcode` keys, run-together names (`authtoken`, `sessionkey`, `signingkey`) and session ids however separated (`session_id`, `session.id`) count as secret too. With `accessLog.http.bytes`, a file body's size isn't read (reading its headers would turn Bun's implicit 206 for a slice into a 200).

**bunavel's packages.** Queue, microservices, CQRS, events, schedule, outbox, locks, resilience, health, Redis pub/sub, lifecycle hooks, WebSocket gateways and `app.onUnhandledError` log through `LoggerModule` (contexts `bunavel:queue`, `bunavel:http`...) unless given a `logger` option of their own, which still takes any object with their methods; a `Logger` fits all of them. `frameworkLogs: false` keeps them on the console.

**Testing.** `bunavel/logger/testing` captures records as they are written (sanitized and redacted):

```ts
const app = await Test.createTestingModule({
  imports: [AppModule, LoggerModule.forRoot(testLoggerOptions())], // nothing printed, level trace
}).compile();
const logs = captureLogs(app.get(Logger));
await app.handle('/users/7');
expect(logs.find('GET /users/7 200')?.fields.route).toBe('/users/:id');

const { logger, logs: unit } = createTestLogger(); // a logger of its own, for unit tests
```

`bun bench/logger.ts` compares JSON throughput to /dev/null (`PINO=/path/to/pino` adds pino). On an Apple M2 Max with Bun 1.4.5 (medians of three runs in `bench/all.ts`): about 2.0M lines/s with redaction on and 2.6M with it off (1.9M with child bindings, 1.6M with a nested object field), against 0.76M for pino 10.4 and 4.1M for a bare `JSON.stringify` into a FileSink. A disabled call costs about 2 ns more than allocating its fields object (6.8 ns against 4.9 ns); pino's no-op methods cost 4.2 ns. Short messages and string values remember their redaction, and a logger's bindings are written as JSON prepared once. For what a request pays with access logs on, see [Tracing](#tracing)'s overhead table.

## Tracing

`bunavel/telemetry` is OpenTelemetry tracing with no dependencies: spans follow the OpenTelemetry semantic conventions, trace context is W3C `traceparent`/`tracestate`, and spans are exported over OTLP/HTTP with `fetch`.

```ts
@Module({
  imports: [
    TelemetryModule.forRoot({
      serviceName: 'orders', // else OTEL_SERVICE_NAME
      tracing: { exporter: { endpoint: 'http://collector:4318' } }, // else OTEL_EXPORTER_OTLP_ENDPOINT
    }),
  ],
})
class AppModule {}
```

**What gets spans.** Each is a child of the incoming trace context, or of the span of the call it runs in:

| Call                                                                            | Span                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP requests (routes, mounts, 404s)                                            | SERVER `GET /users/:id` (the route template), `http.request.method`, `http.route`, `url.path`, `user_agent.original`, `http.response.status_code`; 5xx and unhandled errors are ERROR with an `exception` event                                                                       |
| Microservice requests and events, every transport                               | client side CLIENT `send sum` / PRODUCER `send order.placed` (gRPC: CLIENT `HeroService/FindOne`, `rpc.*`); server side SERVER `process sum` / CONSUMER `process order.placed`, with `messaging.system` and `messaging.destination.name`; a streamed reply left early is not an error |
| Queue jobs                                                                      | CONSUMER `process emails/send`, child of the code that called `queue.add()`                                                                                                                                                                                                           |
| Scheduled runs                                                                  | INTERNAL, named after the job, each run a new trace                                                                                                                                                                                                                                   |
| CQRS                                                                            | INTERNAL `command CreateUser`, `query GetUser`, `event UserCreated`                                                                                                                                                                                                                   |
| GraphQL operations                                                              | INTERNAL `query GetUser`, `graphql.operation.type` and `.name`; ERROR when the result has errors                                                                                                                                                                                      |
| `trace.fetch()` (and `globalThis.fetch` with `instrument: { fetch: 'global' }`) | CLIENT `GET`, `url.full` (without credentials or query), `server.address`, `server.port`, status; 4xx and 5xx are ERROR                                                                                                                                                               |
| Your code: `@Span()`, `trace.startActiveSpan()`, `trace.startSpan()`            | INTERNAL                                                                                                                                                                                                                                                                              |

`instrument: { http, rpc, jobs, schedule, cqrs, graphql, fetch }` turns each off. Not covered: the Redis client, `Bun.sql` and the ORMs (Bun's clients have no hook to time a command, and the ORM integrations have no clean one yet).

**Propagation.** `traceparent`, `tracestate` and the request id are read from incoming HTTP headers and written into outgoing calls: `trace.fetch()`, every microservice client, and `queue.add()`. Microservice clients put them in a `headers` field of the packet on transports that carry the packet whole (TCP, Redis pub/sub and streams, NATS, RabbitMQ, MQTT and in-process, on the native wire and the 'nest' wire alike; a @nestjs/microservices server ignores it, as the interop tests check on each transport), in Kafka record headers, and in gRPC metadata (a copy of the call's own). Every transport carries them from a bunavel client to a bunavel server, as the propagation tests check on each. A request or message starts from its own context only: a server started inside a span (`app.listen()` in a bootstrap span) doesn't make it every request's parent. Servers read that field, else the transport's own headers (NATS headers, AMQP and MQTT 5 properties, Kafka headers, gRPC metadata), so context from other OpenTelemetry clients is picked up too. Jobs carry it in BullMQ's own `telemetry.metadata` job option. `trace.inject(headers)` writes it into anything else.

**In code.** The active span lives in the same AsyncLocalStorage as the request:

```ts
class Billing {
  @Span() // 'Billing.charge' (a subclass's instance: 'Subclass.charge')
  async charge(order: Order) {
    trace.active()?.setAttribute('order.id', order.id);
    return trace.startActiveSpan('stripe.call', () => this.stripe.charge(order));
  }
}
```

With `LoggerModule`, every log line written in a span carries `traceId` and `spanId`. A `@Span()` method that returns a lazy thenable (a query builder that runs only when awaited) has it awaited at once, so the span covers the work, which then runs even if the caller never awaits it. An error's message and stack (the `exception` event) and the status message are stripped of credentials before export, as the logger strips them (URL userinfo, tokens, secret pairs; the host is kept). Attribute values OpenTelemetry can't carry are dropped (`null`, objects, functions); a BigInt is written as its text and an array keeps its string, number and boolean items, as text.

**Export.** Spans go through a batch processor: at most `batch.maxQueueSize` (2048) wait, past that new spans are dropped and counted (`app.get(Telemetry).stats` has `exported`, `dropped`, `failed`); a batch goes out at `maxExportBatchSize` (512) or every `scheduledDelayMillis` (5000), one request at a time, retried on network errors (not a refused connection: nothing listens, the next batch tries again), 429, 502, 503 and 504 with exponential backoff (and `Retry-After`) within `exportTimeoutMillis` (30 000). `app.close()` exports what's left; `telemetry.forceFlush()` does it on demand. Both make one attempt per batch, without backoff, and keep to their timeout (`exportTimeoutMillis` by default): past it the export in flight is aborted and what's left counts as `failed`, so a hung collector can't hold up shutdown. The body is OTLP JSON, or protobuf with `protocol: 'http/protobuf'` (hand-encoded, no dependency). Integer attributes past 2^53 go as doubles. `exporter` also takes your own `{ export(spans, signal) }` (`InMemorySpanExporter` for tests) or `false`.

**Configuration.** The standard variables apply: `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`, `OTEL_EXPORTER_OTLP_ENDPOINT` / `_TRACES_ENDPOINT`, `_HEADERS`, `_TIMEOUT`, `_PROTOCOL`, `OTEL_TRACES_SAMPLER` / `_ARG` (`always_on`, `always_off`, `traceidratio`, `parentbased_*`), `OTEL_BSP_*`, `OTEL_TRACES_EXPORTER=none` and `OTEL_SDK_DISABLED`. Module options win over them. Samplers: `alwaysOn`, `alwaysOff`, `traceIdRatio(0.1)` (decided by the trace id, so every service agrees) and `parentBased(root)` (the default, `parentBased(alwaysOn)`). A sampled-out span still propagates its context, unsampled.

**Next to the OpenTelemetry SDK.** If `@opentelemetry/api` can be imported and the app registered an SDK tracer provider, spans are started and ended through it instead (the SDK's sampler, ids and exporters), so bunavel's spans appear in the app's existing pipeline. `openTelemetryApi: false` keeps them on bunavel's exporter; passing the API module uses it directly.

**Overhead.** Without `TelemetryModule` and `LoggerModule`, a request pays one property read. With them, nothing reads the request's URL or headers unless an observer needs them (Bun builds both on first access, and the headers alone cost about 8% here), the observed call rides on the request's call scope instead of a second AsyncLocalStorage run, nothing reads the clock when no observer times calls, and a sampler that never samples (`alwaysOff`) makes no span: ids and the incoming `traceparent` are only read when a line is logged or a call is sent. Parent-based sampling (the default) has to read `traceparent`, so every traced request pays for the headers. `bun bench/observability.ts` serves one JSON route in fresh processes under `oha` (64 connections, 4 s per run, five interleaved rounds, medians, M2 Max on a shared machine):

| Setup                                             |  req/s | vs plain |
| ------------------------------------------------- | -----: | -------: |
| plain                                             | 101.5k |        — |
| `LoggerModule` (access log, request ids)          |  85.5k |   −15.8% |
| tracing on, `alwaysOff`                           |  97.2k |    −4.2% |
| metrics (Prometheus endpoint, all automatic ones) |  95.4k |    −6.1% |
| tracing, every request sampled and exported       |  75.0k |   −26.1% |
| `LoggerModule` and tracing                        |  69.2k |   −31.8% |

On this route the framework's whole request costs about 10 µs; an access line adds about 1.5 µs (an ISO time, an id, the path and a JSON line of about 250 bytes), a sampled span about 2.5 µs including its share of the export (about 440 ns of JSON encoding per span, plus the headers read for `traceparent`), so on real handlers the share is far smaller. Protobuf export is smaller on the wire but encodes about 15 times slower in JavaScript, so JSON stays the default.

## Metrics

`TelemetryModule` also keeps metrics, on by default (`metrics: false` turns them off), with an opt-in Prometheus endpoint and OTLP export.

```ts
TelemetryModule.forRoot({
  metrics: {
    prometheus: { port: 9464 }, // opt-in; a port of its own (keep it private), or true / { path } on the app's server
    exporter: { endpoint: 'http://collector:4318' }, // OTLP every `interval` ms (default 60 000)
  },
});

class Orders {
  private readonly placed = inject(Metrics).counter('orders.placed', {
    description: 'Orders placed.',
  });

  place(order: Order) {
    this.placed.add(1, { region: order.region });
  }
}
```

**Instruments.** `counter()` (only goes up), `upDownCounter()`, `gauge()` (last value), `histogram()` (explicit buckets: OpenTelemetry's defaults, or its seconds buckets for unit `s`, or `boundaries`), and `observableGauge(name, () => value)` read at collection. Values are cumulative. Each instrument keeps at most `cardinalityLimit` (2000) attribute sets; past that new ones go to one series marked `otel.metric.overflow`, so a runaway attribute (a user id) can't grow memory.

**Automatic metrics**, with OpenTelemetry's semantic names:

| Metric                                                                                       | Recorded for                                                                                                                             |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `http.server.request.duration` (s), by method, route template, status, scheme, `error.type`  | HTTP requests                                                                                                                            |
| `http.server.active_requests`                                                                | HTTP requests in flight                                                                                                                  |
| `messaging.process.duration` (s), by system, destination, `bunavel.outcome`, `error.type`    | microservice messages handled, queue jobs (`messaging.system` `bullmq`)                                                                  |
| `messaging.client.operation.duration` (s)                                                    | microservice requests and events sent (a request until its reply)                                                                        |
| `http.client.request.duration` (s)                                                           | `trace.fetch()`                                                                                                                          |
| `bunavel.handler.duration` (s), by kind, name, outcome                                       | scheduled runs, CQRS commands, queries and events                                                                                        |
| `nodejs.eventloop.delay.p50` / `.p90` / `.p99` / `.max` / `.mean` (s)                        | the event loop, over the last minute, from a timer sampled every 100 ms (`monitorEventLoopDelay` costs about 3% of a busy server in Bun) |
| `process.memory.usage` (bytes), `bunavel.runtime.heap`, `process.cpu.time`, `process.uptime` | the process                                                                                                                              |
| `health.status`, `health.check.status` by `health.check.name` (1 up, 0 down)                 | `bunavel/health`'s readiness checks, read at collection (cached for the health module's `cacheTtl`)                                      |

`instrument: { http, rpc, jobs, handlers, fetch, runtime, health }` turns each off. Not covered: connection pool statistics (Bun.sql and the ORMs don't expose them).

**Prometheus.** Off unless `metrics.prometheus` is set: the endpoint has no authentication, so put it on a port of its own (`prometheus: { port: 9464, hostname: '127.0.0.1' }`) that only your scraper reaches. With `prometheus: true` (or `{ path }`) it is served on the app's server; a route already on that path fails the app's start (`Duplicate route GET /metrics`). `GET /metrics` answers the text format 0.0.4: names with dots as underscores, unit suffixes (`_seconds`, `_bytes`) and `_total` for counters, histograms as cumulative `_bucket{le=...}`, `_sum` and `_count`. The endpoint is a mount that isn't observed: a scrape writes no access log line and makes no span or request metric. `prometheus: { port, hostname }` serves it from a `Bun.serve` of its own instead (`app.get(Telemetry).metricsPort`), stopped with the app. A cumulative series' start time is taken once when it begins, so it never moves between exports. A series is keyed by its attributes in sorted key order (`{ a, b }` and `{ b, a }` are one series, labels written sorted); an attribute value that isn't a string, number or boolean is left out. An observable gauge or package source reading that isn't a finite number (`undefined`, `null`, a BigInt, NaN) is dropped, so one bad callback can't break the export or the scrape; Prometheus label names that sanitize alike (`a.b`, `a_b`) are written once, the first in sorted order, and never keep `:`; metric names that sanitize alike are written once, the first collected; a histogram's attribute named `le` is left out of its Prometheus lines, `le` being the bucket label.

**OTLP.** Metrics are exported over OTLP/HTTP (JSON, or protobuf with `protocol: 'http/protobuf'`) every `interval` ms when an `exporter` is given or `OTEL_EXPORTER_OTLP_ENDPOINT` (or `_METRICS_ENDPOINT`) is set; `OTEL_METRICS_EXPORTER=none` and `OTEL_METRIC_EXPORT_INTERVAL` / `_TIMEOUT` apply. Failed exports are retried with backoff, the timer never keeps the process alive, and `app.close()` exports one last time, within the export timeout (past it the export is aborted and counted as failed). Integer values past 2^53 go as doubles.

**Overhead.** In the same benchmark as tracing, metrics alone (Prometheus endpoint, every automatic metric on) served 95.4k req/s against 101.5k plain (−6.1%): a request's duration series is found by route, method and status in maps of bound series, without building an attribute key.

## Health checks

`bunavel/health` serves liveness and readiness endpoints that answer `{ status, info, error, details }`, and has a `HealthCheckService` for your own endpoints. Its indicators check SQL, Drizzle databases, Prisma clients, TypeORM data sources, Mongoose connections, Redis, S3, queues, the outbox backlog, memory, disk and HTTP. The SQL, Drizzle, Prisma, TypeORM, Mongoose, Redis, S3, queue and outbox indicators import their bunavel package the first time they run, so those packages are optional peers.

```ts
// GET /health/live and GET /health/ready, no controller needed
@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!),
    RedisModule.forRoot(),
    HealthModule.forRoot({
      checks: [
        sqlCheck({ name: 'database' }),
        redisCheck(),
        s3Check({ disk: 'uploads' }),
        queueCheck(),
        diskCheck({ path: '/', thresholdPercent: 0.9 }),
        httpCheck('https://api.stripe.com/healthcheck', {
          name: 'stripe',
          timeout: 3000,
        }),
      ],
      // path: '/health', timeout: 1000, cacheTtl: 1000, details: false,
      // shutdownDelay: 5000 (keep it below app.beforeShutdownTimeout, 30 s by default)
    }),
  ],
})
class AppModule {}
```

With Redis not answering, `GET /health/ready` responds 503:

```json
{
  "status": "error",
  "info": { "database": { "status": "up" } },
  "error": {
    "redis": { "status": "down", "message": "timed out after 1000ms" }
  },
  "details": {
    "database": { "status": "up" },
    "redis": { "status": "down", "message": "timed out after 1000ms" }
  }
}
```

- **Endpoints.** `GET <path>/live` answers `{ status: 'ok', info: {}, error: {}, details: {} }` with a 200 while the process can serve a request. It checks no dependency, so a database outage doesn't make Kubernetes restart every pod. `GET <path>/ready` runs `checks` and answers 200 when all are up, or 503 with the failures under `error`. Both answer `HEAD` and send `cache-control: no-store`. Other methods get a 405. `path` defaults to `'/health'`. With `path: null` neither endpoint is served. The endpoints are mounts, so guards don't run on them and they don't appear in the OpenAPI document.
- **Caching.** A readiness result is reused for `cacheTtl` ms (default 1000), and concurrent readiness requests share one run. Probers ask every few seconds, so a second of staleness changes nothing for them. But without it, every request to a busy or public `/ready` would hit the database, Redis and S3; with it, they get at most one round of checks per second. `cacheTtl: 0` runs the checks per request (concurrent requests still share a run). `check()` is never cached. Shutdown is never served from the cache.
- **Response shape.** `info` holds the checks that are up, `error` the ones that are down, and `details` all of them, in order. Each entry is `{ status: 'up' | 'down', ...data }`, and a down entry also has a `message` and, when the error has one, a `code`. The overall `status` is `ok` (200), `error` (503) or `shutting_down` (503). There is no `degraded` status.
- **Custom endpoints:** `inject(HealthCheckService)`. `check([...])` resolves to the result and doesn't throw when a check fails. `respond([...])` returns it as a Response with a 200 or 503:

  ```ts
  @Controller('/status')
  class StatusController {
    private readonly health = inject(HealthCheckService);
    // Built once: single flight is keyed by the indicator object.
    private readonly checks = [sqlCheck(), memoryCheck({ heapUsed: '512mb' })];

    @Get('/')
    status() {
      return this.health.respond(this.checks, { timeout: 2000 });
    }
  }
  ```

  `check()` also takes plain functions that return `{ [name]: { status, ...data } }`. One that throws is reported down under its function name.

- **Timeouts.** Every check runs concurrently under its own timeout: `timeout` per indicator, otherwise `check(checks, { timeout })`, otherwise `forRoot({ timeout })`, which defaults to 1000 ms. A check still pending at its timeout is reported down with `timed out after 1000ms`, and the response doesn't wait for it. Each indicator gets an `AbortSignal` that aborts at the timeout. `httpCheck` passes it to `fetch`, and `sqlCheck` cancels its query with it.
- **Single flight.** Bun's Redis and S3 clients take no signal, so a timed-out `PING` or `ListObjectsV2` stays open until the server answers or the connection drops. To stop probes from piling such requests up (with S3, enough of them reach Bun's cap on concurrent requests and stall every outbound `fetch` in the process), each indicator runs once at a time. A check that starts while the previous run is still pending joins it. Once a caller has timed out waiting for that run, later checks answer straight away with `previous check still pending`, without sending anything. That lasts until the stuck request ends, or until it is `staleAfter` old (default 5 × the check's timeout; `forRoot({ staleAfter })`). Then one fresh run starts, so a dependency that has recovered shows as up even while the old request is still open (Bun's S3 client can keep one for about 6 minutes). If that run gets stuck too, the next waits 2 × `staleAfter`, then 4 ×, and 8 × at most, so a long outage costs one request per indicator every 8 × `staleAfter` (40 s with the defaults). The first fresh run that answers shows recovery, and from then on the stuck requests no longer hold checks back. At most 16 runs per indicator are pending at any time, stuck ones included (far below Bun's limit of 256 concurrent requests). Past that, checks keep answering `previous check still pending` until the oldest stuck requests end. With the defaults, reaching 16 takes about 9 minutes of outage, longer than Bun keeps a request open. `queueCheck` single-flights each queue and worker part as well. This applies to every indicator, including `custom()` and plain indicator functions, and is keyed by the indicator object. So reuse one object, as `forRoot({ checks })` does, rather than building a new indicator per request.
- **Security.** Error messages are redacted before they're reported or logged. Anything URL-shaped, `user:password@host`, credentials after an authorization scheme (`Bearer`, `Basic`, `Token`, `ApiKey`, `Negotiate`, `NTLM`, `Digest`), bare JWTs, and the values of `key=value` / `key: value` / `"key": "value"` pairs whose key names a secret become `[redacted]`. A key names a secret when it ends with `password`, `passwd` or `secret` (`dbpassword`, `clientsecret`), when it is, or ends after a `_`, `-`, `.` or camelCase hump in, one of `key`, `keyid`, `pass`, `pwd`, `token`, `auth`, `authorization`, `session`, `cookie`, `signature`, `credential(s)` (so `client_secret`, `x-api-key`, `apiKey`, `AWSAccessKeyId`), or when it is `apikey`. Whole keys are matched, not substrings, so `monkey=3`, `keys: 4000`, `author=bob` and the `NoSuchKey:` code stay readable. A quoted value is redacted to its closing quote, JSON escapes included. An unquoted one is redacted to the line end, a `,` `;` `&`, or the next `key=` pair, so `password = my secret phrase` loses the whole phrase. For `Authorization`, `Proxy-Authorization`, `Cookie` and `Set-Cookie`, everything to the line end is redacted, every cookie included. Without a scheme, `user:password@host` is always redacted when the host has a dot or a port or is `localhost`. With a single-label host (`postgres:hunter2@db`), it is redacted only when the password looks like a credential (6 characters or more, mixing letters with digits, cases or symbols) or the user is a common account (`postgres`, `root`, `admin`, `user`...), so `job 12:retry@worker-3` stays readable, but a plain-word password for another user (`app:secret@db`) gets through. Only the first 2000 characters are looked at, with bounded patterns, so a hostile message can't stall the event loop. Messages are capped at 300 characters. That is pattern matching, not a guarantee: a message can still name things that aren't secrets but that you may not want public. Postgres errors, for example, name the database or role (`database "app_prod" does not exist`). `httpCheck` reports neither its URL nor its host: a failed request reports only its error code (`ECONNREFUSED`, `ENOTFOUND`...). `details` defaults to `false` when `NODE_ENV=production`, which reduces every entry to `{ status }`. Set `details: true` to show data and messages there (behind a private probe port), or pass `check(checks, { details: true })` from a guarded controller. When a check goes down or comes back up, the change is logged once through `logger` (default `console`, `false` for none), with the same redacted message.
- **Shutdown.** Readiness flips the moment shutdown starts: `HealthCheckService` listens to `SHUTDOWN_SIGNAL` (see **Serving**), which aborts before any hook runs, whatever the import order. From then on readiness answers 503 `shutting_down` at once without running any check, while liveness stays 200, so an orchestrator stops sending traffic without restarting the pod. `check()` answers `shutting_down` too, unless you pass `{ ignoreShutdown: true }` (use that for a custom liveness endpoint). `shutdownDelay` (ms, default 0) holds shutdown in a `beforeShutdown` hook, which is awaited before any module's `onModuleDestroy`. So the server keeps serving, with every resource still open, for that long after the flip. Keep it below `app.beforeShutdownTimeout` (30 s by default), which cuts the phase short. Load balancers need a few probe intervals to notice. All of this needs `app.enableShutdownHooks()`, so that SIGTERM runs `app.close()`. Without it, the process exits on SIGTERM without serving `shutting_down`.

  ```yaml
  # Kubernetes: the pod is removed from the Service when readiness fails
  livenessProbe:
    httpGet: { path: /health/live, port: 3000 }
    periodSeconds: 10
  readinessProbe:
    httpGet: { path: /health/ready, port: 3000 }
    periodSeconds: 5
    failureThreshold: 1
  lifecycle:
    preStop: { sleep: { seconds: 5 } } # or shutdownDelay: 5000 in HealthModule
  terminationGracePeriodSeconds: 45 # > preStop/shutdownDelay + drain + shutdownTimeout
  ```

  Kubernetes sends SIGTERM and starts removing the pod from its Services at the same time, so for a few seconds traffic can still arrive. A `preStop` sleep holds SIGTERM back during that window. `shutdownDelay` instead keeps serving after SIGTERM, with readiness already failing. Use one or the other.

Indicators (each takes `name` and `timeout`; the name is the key in the response):

| Indicator                                                                   | Up when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Default name                            |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `sqlCheck({ connection?, client? })`                                        | `select 1` succeeds on the SqlModule connection (or the `Bun.sql` client you pass). On timeout the query is cancelled with `query.cancel()`.                                                                                                                                                                                                                                                                                                                                                                                  | `sql`, `sql:<connection>`               |
| `drizzleCheck({ connection? })`                                             | `select 1` on a DrizzleModule database's client: Bun.sql (cancelled on timeout) or bun:sqlite. A database sharing SqlModule's pool (`sql: 'default'`) is the pool `sqlCheck()` pings.                                                                                                                                                                                                                                                                                                                                         | `drizzle`, `drizzle:<connection>`       |
| `prismaCheck({ connection? })`                                              | `SELECT 1` through a PrismaModule client. Prisma cannot cancel a query, so on timeout the ping is abandoned.                                                                                                                                                                                                                                                                                                                                                                                                                  | `prisma`, `prisma:<connection>`         |
| `typeormCheck({ dataSource?, query? })`                                     | `SELECT 1` (or `query`; `FROM DUAL` on Oracle, `FROM DUMMY` on SAP HANA) on a TypeOrmModule data source (SQL drivers). TypeORM cannot cancel a query, so on timeout the ping is abandoned.                                                                                                                                                                                                                                                                                                                                    | `typeorm`, `typeorm:<dataSource>`       |
| `mongooseCheck({ connection? })`                                            | A `ping` command on a MongooseModule connection, cancelled on timeout. Down while the connection is not connected.                                                                                                                                                                                                                                                                                                                                                                                                            | `mongoose`, `mongoose:<connection>`     |
| `redisCheck({ connection?, client? })`                                      | `PING` answers `PONG` on the RedisModule connection, named connections included (or the `RedisClient` you pass).                                                                                                                                                                                                                                                                                                                                                                                                              | `redis`, `redis:<conn>`                 |
| `s3Check({ disk?, client? })`                                               | A `ListObjectsV2` with `maxKeys: 1` succeeds on the StorageModule disk (or the `Bun.S3Client` / disk you pass), so the bucket exists and the credentials can list it (`s3:ListBucket`). Down reports S3's code: `NoSuchBucket`, `SignatureDoesNotMatch`, `ConnectionRefused`... StorageModule is found even when it isn't global.                                                                                                                                                                                             | `s3`, `s3:<disk>`                       |
| `queueCheck({ queues?, workers? })`                                         | Every QueueModule queue (or those named) answers a read over its own connection. With `workers` (default true), every `@Processor` worker for those queues is also either paused (`worker.pause()`, reported up with `paused: true`) or running, not closing, with its connection answering. `data.queues` and `data.workers` give each part's state. Each part has 80% of the timeout, so when one hangs the others are still reported. No registered queue means up. Set `workers: false` in a process that only adds jobs. | `queue`                                 |
| `outboxCheck({ maxBacklog?, maxOldestPendingAgeMs?, maxLagMs?, maxDead? })` | One stats query on the OutboxModule tables, reporting `pending`, `ready`, `inFlight`, `dead`, `oldestPendingAgeMs` and `lagMs`. Down when a limit you set is passed (the message names which), or when the query fails. With no limits it's up while the table answers. Dead letters count only with `maxDead`.                                                                                                                                                                                                               | `outbox`                                |
| `memoryCheck({ heapUsed?, rss? })`                                          | `process.memoryUsage()` is under each threshold you set, in bytes or as `'150mb'`. On Bun, `heapUsed` is JavaScriptCore's heap. Watch `rss` on a liveness-style endpoint, not readiness: taking a leaking pod out of rotation doesn't restart it.                                                                                                                                                                                                                                                                             | `memory`                                |
| `diskCheck({ path = '/', thresholdPercent?, minFree? })`                    | `statfs(path)` from `node:fs/promises`, which Bun implements, shows at most `thresholdPercent` of the space used (a fraction: `0.9` is 90%) and at least `minFree` free. Free means space unprivileged users can write (`bavail`).                                                                                                                                                                                                                                                                                            | `disk`                                  |
| `httpCheck(url, { expectStatus?, method?, headers?, redirect? })`           | `fetch(url)` with the timeout as its signal returns a status in `expectStatus` (a number, a list or a predicate; default any 2xx). The body is discarded and `statusCode` is reported. A failed request reports only its error code.                                                                                                                                                                                                                                                                                          | `http`                                  |
| `microserviceCheck({ client?, transport?, options? })`                      | The `ClientsModule` client (or a client made from the options, closed after the check) connects to the microservice. With `transport` beyond TCP and in-process, import its entry (`bunavel/microservices/kafka`...) before the module that builds the check: `microserviceCheck()` throws at once, naming the import, when it is missing.                                                                                                                                                                                    | `microservice`, `microservice:<client>` |
| `custom(name, (signal) => ..., { timeout? })`                               | The function returns `true`, nothing, or an object of data to report. It's down if it returns `false` or throws. Throw `new HealthCheckError(message, data)` to report data with the failure.                                                                                                                                                                                                                                                                                                                                 | (required)                              |

To write your own reusable indicator, implement `HealthIndicator`: `{ name, timeout?, check({ signal, timeout, resolve }) }`. `resolve(token)` returns a provider from the app (from any module), or `undefined`. The optional peers are typed with local interfaces, so `@bunavel/health` typechecks without them installed.

## Packages

| Package                  | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bunavel`                | Umbrella: `import { Bunavel, Controller, inject } from 'bunavel'`, plus `bunavel/ws`, `bunavel/sql`, `bunavel/redis`, `bunavel/storage`, `bunavel/config`, `bunavel/schedule`, `bunavel/auth`, `bunavel/openapi`, `bunavel/throttler`, `bunavel/events`, `bunavel/cqrs`, `bunavel/inngest`, `bunavel/inngest/testing`, `bunavel/queue`, `bunavel/mail`, `bunavel/testing`, `bunavel/resilience`, `bunavel/locks`, `bunavel/health`, `bunavel/outbox`, `bunavel/workflows`, `bunavel/idempotency`, `bunavel/session`, `bunavel/i18n`, `bunavel/microservices`, `bunavel/cli` (`defineConfig`), and the `bunavel` bin |
| `@bunavel/core`          | DI container, modules, metadata, `DiscoveryService`, `LazyModuleLoader` (zero dependencies)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `@bunavel/http`          | Controllers, the `Bun.serve({ routes })` compiler, application lifecycle; `@bunavel/http/ws` for gateways                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `@bunavel/cli`           | The `bunavel` CLI: `new`, `generate` (modules, controllers, services, resources, guards, interceptors, filters, pipes, middleware, decorators, gateways, apps and libraries, plus queue, events, schedule, health and mail ones, with module auto-registration), `start` (`bun --watch`/`--hot`), `build` (`Bun.build`, `--compile`, `--bytecode`), `info`; monorepos with bun workspace libraries                                                                                                                                                                                                                  |
| `@bunavel/sql`           | `SqlModule` on `Bun.sql` (Postgres, MySQL, SQLite)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `@bunavel/redis`         | `RedisModule`, `CacheModule`, `RedisPubSub` and `RedisWsAdapter` on `Bun.redis`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `@bunavel/storage`       | `StorageModule` and named disks on `Bun.S3Client`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `@bunavel/config`        | Typed config validated with Standard Schema                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `@bunavel/schedule`      | `@Cron`, `@Interval`, `@Timeout` on `Bun.cron`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `@bunavel/openapi`       | OpenAPI 3.1 from routes and Standard Schemas, `@ApiTags`/`@ApiResponse`..., Scalar or Swagger UI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `@bunavel/throttler`     | `ThrottlerModule`, `ThrottlerGuard`, `@Throttle`, `@SkipThrottle`; memory and `Bun.redis` stores                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `@bunavel/events`        | `EventsModule`, `EventEmitter` and `@OnEvent`: in-process events with wildcards and typed payloads                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `@bunavel/cqrs`          | `CqrsModule`, `CommandBus`, `QueryBus`, `EventBus`, `@CommandHandler`, `@QueryHandler`, `@EventsHandler`, `@Saga` on async iterables, `AggregateRoot` and `EventPublisher`, typed `Command<T>`/`Query<T>` results, an `UnhandledExceptionBus`; no RxJS                                                                                                                                                                                                                                                                                                                                                              |
| `@bunavel/inngest`       | `InngestModule`, `@InngestFunction` on providers, typed events; the SDK's serve handler mounted on the app or a Connect worker; `@bunavel/inngest/testing` runs functions in tests                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `@bunavel/queue`         | `QueueModule`, `@Processor`, typed jobs, `@Scheduled` job schedulers and a status handler on BullMQ (Bun's Redis client and ioredis)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `@bunavel/testing`       | `Test.createTestingModule()` with provider, guard, interceptor, filter and module overrides, `useMocker` and scoped `resolve()`; the `request(app)` helper; `connectWs()` for gateways                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `@bunavel/mail`          | `MailModule` and `Mailer`: Resend, Postmark, test and log transports over `fetch`, React Email templates, retries, fallback, batches and queued sending                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `@bunavel/resilience`    | `ResilienceModule`, `@Retry`, `@Timeout`, `@CircuitBreaker`, `@Bulkhead`, `@Fallback`, presets and `ResilienceService` policies, on routes, gateways, processors and any provider method                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `@bunavel/locks`         | `LocksModule`, `Locks`, `@OnOneInstance`, `@WithoutOverlapping`, `@LeaderElection`: leases with fencing tokens on Postgres (`Bun.sql`), Redis (`Bun.redis`) or memory; `bunavel/locks/testing` for a store contract suite                                                                                                                                                                                                                                                                                                                                                                                           |
| `@bunavel/health`        | `HealthModule` (`/health/live`, `/health/ready`) and `HealthCheckService` answering `{ status, info, error, details }`; SQL, Drizzle, Prisma, TypeORM, Mongoose, Redis, S3, queue, outbox, microservice, memory, disk, HTTP and custom indicators                                                                                                                                                                                                                                                                                                                                                                   |
| `@bunavel/outbox`        | `OutboxModule`, `Outbox.add(tx)`, `@OnOutboxMessage`, `OutboxInbox`, `OutboxDeadLetters`: a transactional outbox and inbox on `Bun.sql` (Postgres, MySQL, SQLite) with `SKIP LOCKED` claims, per-key ordering, retries, dead letters, LISTEN/NOTIFY wakeups and BullMQ, Inngest, in-process events or function publishers                                                                                                                                                                                                                                                                                           |
| `@bunavel/webhooks`      | `WebhooksModule`, `Webhooks.dispatch(tx)`, `WebhookEndpoints`, `WebhookDeliveries`, `@VerifyWebhook`: signed webhooks through the outbox (Standard Webhooks, retries, rotation, SSRF checks, encrypted secrets) and verified incoming ones, stores on `Bun.sql`                                                                                                                                                                                                                                                                                                                                                     |
| `@bunavel/idempotency`   | `IdempotencyModule`, `@Idempotent`, `IdempotencyInterceptor`: IETF Idempotency-Key handling (stored responses replayed with `Idempotent-Replayed`, 422 on a reused key, 409 or wait while in flight, per-user scopes), memory, `Bun.redis` and `Bun.sql` stores                                                                                                                                                                                                                                                                                                                                                     |
| `@bunavel/session`       | `SessionModule`, `session(ctx)`, `SessionService`, `@Session()`, `login`/`logout`, `sessionAuthenticator`, `SessionUpgradeGuard`: server-side sessions in a signed cookie with rotation, regenerate, flash, rolling, idle and absolute timeouts, Standard Schema data; memory (LRU), `Bun.redis`, `Bun.sql` and AES-GCM cookie stores                                                                                                                                                                                                                                                                               |
| `@bunavel/i18n`          | `I18nModule`, `I18nService.t()`, `i18n(ctx)`, `t()`, `runInLanguage`, `@UseLanguage`, `FileLoader` and query, Accept-Language, header, cookie and user resolvers: JSON or YAML catalogs (watched in dev) or in memory, the language resolved once per call (requests, microservice and WebSocket messages, jobs), ICU-style plural, select, number and date messages compiled once, fallback chains, generated key types and translated validation messages                                                                                                                                                         |
| `@bunavel/workflows`     | `WorkflowsModule`, `@Workflow`, `WorkflowClient`, `WorkflowSchedules`, `WorkflowWorker`, `ManualWorkflowClock`: durable workflows in the app, state in its own database (Postgres, MySQL, SQLite on `Bun.sql`) with journal replay, retries, compensation, durable sleeps and signals, child workflows, schedules, concurrency and rate limits, and leased workers                                                                                                                                                                                                                                                  |
| `@bunavel/drizzle`       | `DrizzleModule`, `@InjectDrizzle`, `getDrizzleToken`, `DrizzleTransactionHost`, `@Transactional`, `bunSqlOf`: Drizzle ORM on Bun's drivers (Bun.sql Postgres, bun:sqlite), sharing a SqlModule pool, with AsyncLocalStorage transactions and outbox writes in a Drizzle transaction                                                                                                                                                                                                                                                                                                                                 |
| `@bunavel/prisma`        | `PrismaModule`, `@InjectPrisma`, `getPrismaToken`, `PrismaTransactionHost`, `@Transactional`, `PrismaBunSql`: your generated Prisma 7 client as a provider, connected at boot and disconnected on shutdown, AsyncLocalStorage interactive transactions, and a Prisma driver adapter on Bun.sql that shares a SqlModule pool and carries outbox writes                                                                                                                                                                                                                                                               |
| `@bunavel/typeorm`       | `TypeOrmModule` (`forRoot`, `forRootAsync`, `forFeature`, `autoLoadEntities`), `@InjectRepository`, `@InjectDataSource`, `@InjectEntityManager`, `TypeOrmTransactionHost`, `@Transactional`, `BunSqliteDriver`, adapted entity decorators: TypeORM data sources as providers, AsyncLocalStorage transactions that injected repositories follow, and TypeORM on bun:sqlite                                                                                                                                                                                                                                           |
| `@bunavel/mongoose`      | `MongooseModule` (`forRoot`, `forRootAsync`, `forFeature`), `@InjectModel`, `@InjectConnection`, `@Schema`, `@Prop`, `SchemaFactory`, `MongooseTransactionHost`, `@Transactional`: Mongoose connections and models as providers, schemas from classes, and transactions every query joins through AsyncLocalStorage                                                                                                                                                                                                                                                                                                 |
| `@bunavel/microservices` | `@MessagePattern`, `@EventPattern`, `Bunavel.createMicroservice()`, `app.connectMicroservice()`, `ClientsModule` and `ClientProxy`: TCP and in-process transports, and Redis, NATS, RabbitMQ, Kafka, MQTT and gRPC from their own entries (`@bunavel/microservices/kafka`...), with guards, pipes, interceptors and filters on message handlers                                                                                                                                                                                                                                                                     |
| `@bunavel/logger`        | `LoggerModule`, `Logger`, `@InjectLogger`: levels, child loggers, per-call request ids and fields, JSON and pretty output through a buffered Bun FileSink, redaction, access logs; `bunavel/logger/testing` captures records                                                                                                                                                                                                                                                                                                                                                                                        |
| `@bunavel/telemetry`     | `TelemetryModule`, `trace`, `@Span`, `Telemetry`, `Metrics`: OpenTelemetry metrics (counters, histograms, gauges; HTTP, messaging, job, runtime and health metrics) on a Prometheus endpoint and over OTLP, and spans for requests, messages, jobs, scheduled runs, CQRS and GraphQL, W3C trace context over HTTP and every microservice transport, OTLP/HTTP export (JSON or protobuf) over fetch with a bounded batch processor, samplers, OTEL_* configuration, an optional `@opentelemetry/api` bridge                                                                                                          |
| `@bunavel/graphql`       | `GraphQLModule`, code-first (`@ObjectType`, `@Field`, `@Resolver`, `@Query`...) and schema-first resolvers over graphql-js on Bun.serve routes, with guards, interceptors, filters and Standard Schema `@Args`, graphql-ws subscriptions on Bun's WebSocket, SSE, loaders, depth/complexity limits and GraphiQL in development                                                                                                                                                                                                                                                                                      |

Every package depends only on `@bunavel/core` (`@bunavel/auth`, `@bunavel/openapi`, `@bunavel/inngest`, `@bunavel/testing` and `@bunavel/resilience` also on `@bunavel/http`; `@bunavel/events` only for the `Register` type; `@bunavel/inngest` also on the `inngest` SDK, with `@inngest/test` as an optional peer loaded only by `bunavel/inngest/testing`; `@bunavel/queue` also on `bullmq` and `ioredis`, and only its subpath `bunavel/queue` loads them, not the root `bunavel` import; `@bunavel/mail` has no dependencies, with React Email, React and `@bunavel/queue` as optional peers imported only when used, through `bunavel/mail`; `@bunavel/resilience` has `@bunavel/events` as an optional peer; `@bunavel/locks` also on `@bunavel/sql` and `@bunavel/redis`, for their connection tokens; `@bunavel/health` also depends on `@bunavel/http`, with `@bunavel/sql`, `@bunavel/redis`, `@bunavel/storage`, `@bunavel/queue`, `@bunavel/outbox`, `@bunavel/drizzle`, `@bunavel/prisma`, `@bunavel/typeorm`, `@bunavel/mongoose` and `@bunavel/microservices` as optional peers imported only by the indicators that use them; `@bunavel/microservices` also on `@bunavel/http`, for the enhancer decorators, with optional peers each loaded only by its own transport, which only that transport's entry imports (`@bunavel/microservices/redis`...): `@bunavel/redis` (Redis), `@nats-io/transport-node` (NATS), `amqplib` with `amqp-connection-manager` (RabbitMQ), `@platformatic/kafka` (Kafka), `mqtt` (MQTT with `client: 'mqtt.js'`), and `@grpc/grpc-js` with `@grpc/proto-loader` (gRPC); `@bunavel/drizzle` also on `@bunavel/sql`, with `drizzle-orm` as a peer, whose drivers it imports only when it has to pick one; `@bunavel/prisma` also on `@bunavel/sql`, with `@prisma/client` as a peer it never imports: your generated client is passed in; `@bunavel/webhooks` also on `@bunavel/http`, `@bunavel/outbox` and `@bunavel/sql`, with `@bunavel/events` as an optional peer; `@bunavel/idempotency` and `@bunavel/session` also on `@bunavel/http`, `@bunavel/sql` and `@bunavel/redis`, for their connection tokens; `@bunavel/i18n` also on `@bunavel/http`, for the validation message hook; `@bunavel/typeorm` has `typeorm` as a peer, and `@bunavel/mongoose` `mongoose`; `@bunavel/workflows` also on `@bunavel/http` (the shutdown signal) and `@bunavel/sql` (the connection token and the transaction unwrapping), with `@bunavel/events` as an optional peer; `@bunavel/logger` and `@bunavel/telemetry` have no dependencies, `@opentelemetry/api` being an optional peer of the latter, imported only when present). The tests in `test/` import public package names only, so they double as a check that the exports work.

```bash
bun run prisma:generate   # before bun test and bun run typecheck (and after editing test/fixtures/prisma/schema.prisma): the Prisma suites' client
bun test            # behaviour + DI tests
bun run typecheck   # also enforces the @ts-expect-error handler-typing checks
bun run lint        # oxlint (CI denies warnings); bun run lint:padding checks blank lines between statements
bun run fmt         # bun fmt; CI runs bun run fmt:check
bun run dev         # examples/basic
bun install && cd bench && bun install && bun run.ts   # raw Bun / bunavel / elysia / hono / nest (node, fastify, express)
SUITE=features bun run.ts                              # HTTP features: compression, CORS, security headers, CSRF, signed cookies, sessions, versions, prefix, idempotency, SSE, uploads, access logs, tracing, everything on
bun graphql.ts && bun ws.ts                            # GraphQL (Yoga, Apollo, Mercurius) and WebSocket echo
caffeinate -i bun all.ts                               # every phase above, plus logger and microservices (brokers in Docker), unattended
bun report.ts results-features.json                    # a results file as a Markdown table
```

## Benchmarks

`bench/all.ts` waits for an idle machine before each phase (1-minute load under 2), checks that other processes use less than one core before every server process, and measures again when the machine slept during a run. Within each group of scenarios it measures every server in turn, each in a fresh process, and each pass starts with a different server, so a slowdown partway through a run lands on all of them about equally rather than on whichever ran last. The original seven routes form one group: a server runs all seven before the next server starts. Results go to `bench/results*.json` and logs to `bench/logs/`.

The bench uses `oha` if it's on PATH, and falls back to a built-in Bun client otherwise. Each server is a single process (Bun, or Node for the `@node` rows), which is single-threaded. At around 100k req/s the server's core is saturated and `oha` is not. Runs vary by about ±10%, so read small differences as ties.

Every server must give the same response (status, body, and the scenario's headers with their expected values) before it is timed. On `/limited`, two more requests must also show the remaining count going down, so a limiter that isn't counting fails. The newer scenarios each run in a fresh server process with only their own setup, so the original seven are unaffected:

- **`/mw`**: a global middleware (`app.use()`) and one targeted at the route (`consumer.apply().forRoutes()`, `app.use('/mw')` in Hono, a `guard` in Elysia), each setting a header.
- **static**: a 1 KiB and a 100 KiB file. bunavel uses `useStaticAssets()`, Nest uses `useStaticAssets()` (serve-static on Express and the Node adapter, `@fastify/static` on Fastify), Hono uses `serveStatic` from `hono/bun`, Elysia uses `@elysiajs/static` with its defaults, and raw Bun uses `Bun.file()` behind a `..` check.
- **`/limited`**: request ids plus a rate limit of 10⁹ per minute, so no request gets a 429. bunavel uses `requestId()` and `ThrottlerGuard`, Nest uses `@nestjs/throttler` with a hand-written id middleware, Hono uses `hono/request-id` and `hono-rate-limiter`, and Elysia uses `elysia-rate-limit` with an `onRequest` id.
- **`/scoped`**: a controller injecting a `Scope.REQUEST` provider that reads a header. This one runs on bunavel and Nest only, since the others have no DI container.

Thousands of req/s on an Apple M2 Max (12 cores, 32 GB), macOS 26.5, Bun 1.4.5, Node 24.22, oha 1.17, run with `bench/all.ts` on 11 December 2026 (`@nestjs/core` 12.6, Fastify 5.12, Express 5.3, Hono 4.13, Elysia 1.4). Settings were the defaults: 5 s per scenario after a 1 s warm-up (`SECONDS=5`), with 128 connections (`CLIENTS=4` × `CONNS=32`). `RUNS=n` repeats the whole matrix, writes the median req/s per row, and lists cells whose runs differ by more than 10%. Each table is the median of three full runs (`RUNS=3`). In this one, 30 of 117 cells had runs more than 10% apart. Almost all of them are on the first seven routes: raw `Bun.serve` and bunavel were slower in the first pass than in the other two, and Elysia was faster in the third. The median is the middle run, so a single outlying pass doesn't move it.

| Scenario                       | raw | bunavel | elysia | hono | nest node @bun | nest node @node | nest fastify @bun | nest fastify @node | nest express @bun | nest express @node |
| ------------------------------ | --: | ------: | -----: | ---: | -------------: | --------------: | ----------------: | -----------------: | ----------------: | -----------------: |
| GET /health (text)             | 120 |     117 |    120 |  116 |             75 |              72 |                70 |                 68 |                61 |                 48 |
| GET /users/:id (json)          | 114 |     110 |    112 |  114 |             73 |              67 |                67 |                 63 |                57 |                 42 |
| POST /users (zod)              |  85 |      80 |     80 |   93 |             59 |              53 |                55 |                 51 |                45 |                 35 |
| GET /me (guard+intercept)      | 100 |      93 |     92 |  101 |             60 |              56 |                57 |                 55 |                48 |                 38 |
| GET /projects/:id (policy)     |  99 |      91 |     89 |   97 |             63 |              55 |                56 |                 54 |                48 |                 37 |
| POST /orders (full stack)      |  74 |      68 |     68 |   79 |             52 |              43 |                47 |                 44 |                38 |                 30 |
| GET /boom (filter → 422)       | 105 |      99 |    100 |  107 |             68 |              51 |                62 |                 51 |                48 |                 36 |
| GET /mw (2 middleware)         | 110 |     104 |    102 |   91 |             71 |              62 |                63 |                 58 |                53 |                 41 |
| GET static 1 KB                |  31 |      39 |     31 |   19 |             31 |              27 |                27 |                 21 |                31 |                 24 |
| GET static 100 KB              |  23 |      25 |     23 |   15 |             15 |              15 |                13 |                 13 |                15 |                 15 |
| GET /limited (req-id+throttle) |  86 |      79 |     75 |   73 |           5.0¹ |            6.2¹ |              5.0¹ |               6.3¹ |              5.0¹ |               6.1¹ |
| GET /scoped (Scope.REQUEST)    |   – |      96 |      – |    – |             46 |              37 |                44 |                 37 |                39 |                 28 |

¹ `@nestjs/throttler` 6.8 keeps one timestamp per hit and filters the whole list on every request. Within the 60 s window no hit expires, so each request costs more than the last: in consecutive 2 s slices it fell from 9.2k to 4.5k, 3.5k and 3.0k req/s. These cells are averages over the 5 s run that follows a 1 s warm-up (which already fills the list), so with a longer `SECONDS` they come out lower, and the gap to the other servers depends on it. Every request comes from one IP into one key, which is this store's worst case, not the typical cost of a rate limit in Nest.

On routing, guards, validation and middleware, bunavel is within 9% of hand-written `Bun.serve` (0.92× to 0.97×) and level with Elysia (0.97× to 1.03×). Against Hono, bunavel is level on `/health` (1.01×) and ahead on `/mw` (1.14×); on the other six routes this run is not conclusive (see below). Against Nest, bunavel is 1.3 to 2.7 times faster, depending on the adapter and route, and 1.56 to 1.93 times faster than Nest on Fastify under Node. Middleware compiled into the route costs nothing measurable. The `Scope.REQUEST` route, which builds its instances on every request, runs at 96k req/s. That is level with bunavel's own singleton routes (110k on `/users/:id`, 93k on `/me`) and 2.1 to 3.5 times Nest's request scope.

In this run Hono came out ahead of bunavel on most of the first seven routes: bunavel served 0.86× Hono's rate on `POST /users`, 0.87× on `/orders`, 0.92× to 0.94× on `/me`, `/projects/:id` and `/boom`, and 0.96× on `/users/:id`. Hono was also ahead of the raw server on `POST /users` and `/orders` (93k against 85k, 79k against 74k), which is not expected of a framework that runs on `Bun.serve`. A second run later the same day, with `run.ts` filtered to raw, bunavel and Hono (same harness and settings, the same seven routes, three passes with a rotated order, other desktop apps running), gave the opposite:

| Scenario                   | raw | bunavel | hono |
| -------------------------- | --: | ------: | ---: |
| GET /health (text)         | 109 |     107 |  103 |
| GET /users/:id (json)      | 104 |     102 |   91 |
| POST /users (zod)          |  76 |      72 |   71 |
| GET /me (guard+intercept)  |  89 |      85 |   77 |
| GET /projects/:id (policy) |  89 |      82 |   72 |
| POST /orders (full stack)  |  66 |      61 |   61 |
| GET /boom (filter → 422)   |  95 |      90 |   84 |

There, bunavel served 1.00× to 1.14× Hono's rate on every route, and raw was ahead of both. One cell (bunavel on `/health`) had runs more than 10% apart. The machine wasn't idle, and all three servers were slower than in the first run, Hono most of all. Until a full run on an idle machine settles it, treat the order of bunavel and Hono on these routes as undecided.

Static files are served by Bun itself (`useStaticAssets()`'s default `native: true`): 39k req/s for 1 KB and 25k for 100 KB. That is ahead of raw `Bun.file()` and Elysia (31k and 23k each) and Hono (19k and 15k). An app with global middleware gets the same speed by opting a directory out of middleware with `{ middleware: false }`. A root directory next to module middleware on `/api/*` (a single-page app with API auth) is served natively without any option. In interleaved runs both came within 3% of the plain native numbers.

Otherwise, and with `native: false`, files come from the JavaScript handler, which checks each cached file with a `stat()` so that a deleted file is a 404. It runs about 5% behind Elysia (25.9k and 18.7k against 27.1k and 19.6k in an interleaved run), because Elysia caches each file's stat for good and doesn't see changes on disk. That `stat()` stays: skipping it while the watcher is quiet would bring back 500s for files deleted during a deploy, before the event arrives. Native serving and `{ middleware: false }` are the fast paths, and the JavaScript handler stays exact.

On `/limited`, bunavel's request id and in-memory throttler run at 79k req/s, against 86k for raw, 75k for Elysia and 73k for Hono.

### HTTP features

`SUITE=features bun run.ts`: each scenario turns on one feature in a fresh server process, with the framework's first-party or official module for it. A server with no such module gets `n/a` rather than a hand-written stand-in:

- Elysia has no official compression plugin, and `elysia-compress` caches each compressed body, so a fixed body would never be compressed again.
- Hono's `hono/compress` has gzip and deflate only, and `hono/csrf` checks the origin, not a token.

The `@bun` Nest rows have no tracing cells, because OpenTelemetry's auto-instrumentation makes no spans under Bun. Same machine, date and settings as above. 3 of 147 cells had runs more than 10% apart.

| Scenario                           | bunavel | elysia | hono | nest node @bun | nest node @node | nest fastify @bun | nest fastify @node | nest express @bun | nest express @node |
| ---------------------------------- | ------: | -----: | ---: | -------------: | --------------: | ----------------: | -----------------: | ----------------: | -----------------: |
| GET 10 KB JSON (gzip)              |      27 |    n/a |   17 |             22 |              16 |                16 |                 12 |                18 |                 14 |
| GET 10 KB JSON (br)                |      27 |    n/a |  n/a |             25 |              19 |                17 |                 14 |                20 |                 16 |
| OPTIONS /cors (preflight)          |      80 |     77 |   81 |             72 |              63 |                67 |                 63 |                68 |                 55 |
| GET /cors (simple, Origin)         |     109 |     83 |   75 |             66 |              59 |                60 |                 55 |                54 |                 41 |
| GET /users/:id (security headers)  |      84 |     67 |   80 |             62 |              54 |                51 |                 45 |                49 |                 38 |
| POST /csrf (valid token)           |      70 |    n/a |  n/a |             54 |              45 |                52 |                 46 |                41 |                 30 |
| GET /signed (read + set)           |      79 |     40 |   39 |             56 |              44 |                54 |                 46 |                46 |                 31 |
| GET /session (read)                |      72 |    n/a |  n/a |             41 |              32 |                45 |                 39 |                35 |                 26 |
| POST /session (write)              |      67 |    n/a |  n/a |             41 |              33 |                44 |                 37 |                34 |                 26 |
| GET /v2/users/:id (URI version)    |     110 |    n/a |  n/a |             72 |              67 |                68 |                 64 |                58 |                 44 |
| GET /users/:id (header version)    |     101 |    n/a |  n/a |             70 |              66 |                67 |                 63 |                54 |                 42 |
| GET /api/users/:id (global prefix) |     110 |    107 |  100 |             72 |              67 |                68 |                 63 |                57 |                 44 |
| POST /payments (no key)¹           |      79 |    n/a |  n/a |             55 |              50 |                52 |                 47 |                43 |                 33 |
| POST /payments (fresh key)¹        |      29 |    n/a |  n/a |             33 |              28 |                31 |                 27 |                27 |                 22 |
| GET /sse (10 events)               |      51 |     60 |   45 |             31 |              12 |                30 |                 12 |                29 |                 11 |
| POST /upload (multipart 100 KB)    |      33 |     27 |   25 |            9.1 |             8.7 |                18 |                 14 |               8.7 |                7.8 |
| GET /users/:id (access log)        |      94 |     73 |   78 |             52 |              46 |                48 |                 42 |                41 |                 31 |
| GET /users/:id (tracing)           |      92 |     39 |   69 |            n/a |              43 |               n/a |                 28 |               n/a |                 21 |
| GET 10 KB JSON (everything on)     |      23 |    n/a |   13 |            n/a |              10 |               n/a |                6.1 |               n/a |                7.3 |

¹ Measured with the built-in client rather than oha, since every request needs a new `Idempotency-Key`; a fresh key claims the key, clones and hashes the body, and stores the response, with the memory store. The same key sent twice must come back as a replay before the row is timed.

bunavel leads every row but three:

- Elysia streams the 10 SSE events faster (60k against 51k).
- Hono ties on CORS preflights (81k against 80k).
- With a fresh idempotency key, where the store's work dominates, every server lands between 22k and 33k. bunavel is at 29k, behind Nest's node adapter on Bun (33k) and on Fastify under Bun (31k).

Against Nest on Fastify under Node, bunavel is:

- 1.3 times faster on CORS preflights;
- 1.5 to 2.4 times faster on the other single features, uploads at the top;
- 3.3 times faster with tracing and 4.3 times faster on SSE;
- level with a fresh idempotency key (1.07×);
- 3.8 times faster with everything on: compression, CORS, security headers, request ids, access logs and tracing together (23k against 6.1k).

With every request traced (`alwaysOn` sampler, an in-process exporter), bunavel serves 92k req/s. On OpenTelemetry's SDK, Hono serves 69k, Elysia 39k and Nest on Fastify under Node 28k.

### GraphQL

`bun graphql.ts` runs `{ hello }` and a query with a nested field resolver, POSTed as JSON.

- bunavel ran graphql-js 17.1, the only version its package resolved in the bench. On graphql-js 16 it serves about 15 to 20% more (see [graphql-js 16 or 17](#graphql)).
- Hono and Elysia ran GraphQL Yoga 6.2. Elysia mounts Yoga directly, because the official `@elysiajs/graphql-yoga` plugin pins Yoga 3.
- Nest ran `@nestjs/graphql` 14.2 code-first, with Apollo Server 5.5 or Mercurius 16.14.

Every server other than bunavel was on graphql-js 16.15. The results file records the versions each server loaded (`serverVersions`). Same machine, date and settings as above. No cell's runs differed by more than 10%.

| Scenario                      | bunavel | elysia (yoga) | hono (yoga) | nest apollo-express @bun | nest apollo-express @node | nest apollo-fastify @bun | nest apollo-fastify @node | nest mercurius @bun | nest mercurius @node |
| ----------------------------- | ------: | ------------: | ----------: | -----------------------: | ------------------------: | -----------------------: | ------------------------: | ------------------: | -------------------: |
| query { hello }               |      63 |            27 |          26 |                       26 |                        23 |                       35 |                        28 |                  54 |                   43 |
| query user { posts } (nested) |      54 |            26 |          25 |                       22 |                        20 |                       28 |                        23 |                  44 |                   33 |

bunavel serves 63k and 54k req/s. That is 1.17 to 1.23 times Mercurius on Bun (54k and 44k), 2.1 to 2.5 times Yoga on Elysia and Hono, and 2.2 to 2.4 times Apollo on Fastify under Node.

### WebSockets

`bun ws.ts` runs an echo: each connection sends a message, waits for its reply, then sends the next. The table counts round trips a second, in thousands, with 4 client processes of 16 connections each, then with a single connection. bunavel, Elysia and Hono all sit on Bun's own WebSocket server. Nest uses its `ws` and socket.io adapters. Same machine, date and settings as above. No cell's runs differed by more than 10%.

| Scenario             | bunavel | elysia | hono | nest ws @bun | nest ws @node | nest socket.io @bun | nest socket.io @node |
| -------------------- | ------: | -----: | ---: | -----------: | ------------: | ------------------: | -------------------: |
| echo, 64 connections |     137 |    136 |  144 |          105 |            76 |                  84 |                   65 |
| echo, 1 connection   |      47 |     45 |   44 |           38 |            32 |                  29 |                   26 |

With 64 connections, Bun's server is the limit, and the three are within the ±10% noise of each other: Hono at 144k round trips a second, bunavel at 137k (0.96×) and Elysia at 136k. bunavel is 1.8 times Nest's `ws` adapter under Node (76k) and 2.1 times socket.io under Node (65k). On one connection they are level too: bunavel at 47k, Elysia at 45k and Hono at 44k.

### Microservices

`bun microservices.ts` and `bun microservices-nest.ts` measure request–reply with a 71-byte payload. Client and server run in one process. The brokers come from `bun brokers.ts up`: Redis 8, NATS 2, RabbitMQ 4, Mosquitto 2 and Kafka 4.3 in Docker Desktop. Each cell is the median of three 3 s rounds, after one warm-up round that is discarded. bunavel ran its own wire. Nest ran its `@nestjs/microservices` server and client, under Node and under Bun. bunavel's two wires, and Redis pub/sub against streams, alternate round by round. 7 of 52 cells had rounds more than 10% apart, six of them bunavel's. In the pub/sub-against-streams pair, the first counted round was 11 to 15% slower for both. Thousands of requests a second:

| Transport        | bunavel, 1 in flight | Nest @node, 1 | Nest @bun, 1 | bunavel, 64 in flight | Nest @node, 64 | Nest @bun, 64 |
| ---------------- | -------------------: | ------------: | -----------: | --------------------: | -------------: | ------------: |
| TCP              |                 33.8 |          29.6 |         38.7 |                   307 |            136 |           111 |
| NATS             |                  6.1 |           5.4 |          5.6 |                   100 |             57 |            62 |
| Redis (pub/sub)  |                  4.9 |           3.6 |          3.9 |                    60 |             49 |            55 |
| Redis (streams)¹ |                  4.4 |             – |            – |                    53 |              – |             – |
| MQTT             |                  7.0 |           3.6 |          3.8 |                    99 |             74 |            96 |
| RabbitMQ         |                  3.9 |           3.7 |          3.8 |                    48 |             48 |            43 |
| Kafka            |                  2.2 |           2.3 |          2.2 |                  11.1 |           11.9 |          10.6 |

¹ Measured in its own pair, alternating with pub/sub, where pub/sub served 5.7k and 66k; the pub/sub row above comes from the pair of bunavel's two wires.

At 64 in flight, bunavel is ahead of Nest under Node on TCP (2.3 times), NATS (1.8 times), MQTT (1.3 times) and Redis (1.2 times). It ties on RabbitMQ. On Kafka, Nest's `kafkajs` client under Node serves 7% more (11.9k against 11.1k). Nest under Bun is level with bunavel on MQTT (96k against 99k) and slower on the rest. With one request in flight, Nest under Bun is ahead on TCP (38.7k against 33.8k), and bunavel is about 1.9 times Nest on MQTT.

With `wire: 'nest'`, bunavel's numbers come within 5% of its own wire on every transport. Redis streams, alternating with pub/sub, serve about 0.8 times pub/sub's rate (53k against 66k at 64 in flight, 4.4k against 5.7k at 1). Docker Desktop's port forwarder on macOS can cost up to half the rate at some message sizes, so the broker rows compare the frameworks on one machine, not the brokers' own limits.
