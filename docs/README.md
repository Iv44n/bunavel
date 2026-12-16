# bunavel docs

The documentation site, built with [Fumadocs](https://fumadocs.dev) on Next.js. It is a separate app
with its own `package.json` and lockfile, outside the framework's workspaces.

```sh
cd docs
bun install
bun run dev          # http://localhost:3000
bun run build        # the static site in out/ (see CLOUDFLARE.md); fails on MDX errors and broken pages
bun run preview      # serves out/ with wrangler, redirects and headers included
bun run types:check
bun scripts/check-mdx.ts   # lists {, } and < outside code in docs and blog posts, which MDX would parse
bun scripts/check-links.ts # lists /docs and /blog links and #anchors that point at no page or heading
```

Run `bun fmt` from the repository root, not from `docs/`: only the root `.gitignore` is read, and it
keeps the build output out.

The site deploys to Cloudflare Pages as static files; `CLOUDFLARE.md` has the build, the project
settings and the domain setup.

## Structure

Pages are MDX files in `content/docs`. Each folder is a sidebar category; its `meta.json` orders the
pages, and `content/docs/meta.json` orders the categories. Site name, routes and the repository for
"Edit on GitHub" links are in `lib/shared.ts`.

Blog posts are MDX files in `content/blog`, one per post, with `title`, `description`, `author` and
`date` in the frontmatter. `lib/blog.ts` loads them; the routes are under `app/blog`. The writing
rules below apply to posts too, except where a rule says otherwise.

## Writing pages

- **Teach, then reference.** Open with what the feature is for, show the smallest example that runs,
  then build it up one step at a time. Options tables and edge cases go at the end of the page.
- **One running example.** The Overview pages build one app (cats); later pages reuse it where they can.
- **Name the file** of every code block that belongs in one: ` ```ts title="src/cats/cats.controller.ts" `.
- **Only what exists.** Every API on a page is in `packages/*/src`; non-trivial examples are
  type-checked before they're published. Adapt examples from `test/`, `samples/` and `tutorials/` where possible.
- **Stand alone.** Describe bunavel on its own terms, without comparisons to other frameworks. Mention
  another framework only where bunavel interoperates with it. Blog posts are the exception: a
  benchmark post compares by nature. Compare with numbers and their context, and don't knock the
  other framework.
- **Main text is what the user does and sees.** Internals (timers, cache sizes, scan limits, costs in
  ns or µs, which Bun API runs underneath) go in a `## Details` section at the end. Cut them if they
  don't change what the user writes. Keep one cost sentence where performance is the point of the feature.
- **No test reports on feature pages.** No probe matrices, benchmark runs or "used to" history.
  Benchmarks belong on `discover/benchmarks`; upgrade notes belong in release notes.
- **One rule per sentence**, under about 30 words. Split any sentence that has a colon followed by a
  semicolon-separated list, or more than one parenthetical.
- **Lists of three or more items** are bullets or a table, not a sentence.
- **Defaults live in the Options table.** The text says what an option does; the table gives its default.
- **Edge cases: one sentence in the main text, the full list in `## Details`.** For example, "patterns
  that can't match fail at boot" in the text, and the refused spellings in Details.
- **Callouts:** `<Callout title="Hint">` for tips, `<Callout type="warn">` for pitfalls that cost data or
  security. Aim for one to three per page.
- **One owning page per cross-cutting topic** (cancellation, shutdown, request lifecycle, global prefix,
  Standard Schema). Other pages give the one-line consequence and link to it.
- **Show, don't narrate.** A rule that takes more than about 60 words to state gets a snippet.
- **Pages over about 1,500 prose words** get reviewed for a split into a teaching page and a reference
  page or section.
- **Components** available without importing: `Callout`, `Cards`/`Card`, `Tabs`/`Tab`,
  `Steps`/`Step`, `Files`/`Folder`/`File`, `Accordions`/`Accordion`, `TypeTable`.
- **MDX syntax:** outside code, `{`, `}` and `<` start expressions and JSX, so put them in backticks.
- **Links** are absolute (`/docs/overview/guards`) and point at pages that exist.
- Every page has a `title` and a one-sentence `description` in its frontmatter.
