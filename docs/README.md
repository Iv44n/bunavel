# bunavel docs

The documentation site, built with [Fumadocs](https://fumadocs.dev) on Next.js. It is a separate app
with its own `package.json` and lockfile, outside the framework's workspaces.

```sh
cd docs
bun install
bun run dev          # http://localhost:3000
bun run build        # production build; fails on MDX errors and broken pages
bun run types:check
bun scripts/check-mdx.ts   # lists {, } and < outside code, which MDX would parse
bun scripts/check-links.ts # lists /docs links and #anchors that point at no page or heading
```

Run `bun fmt` from the repository root, not from `docs/`: only the root `.gitignore` is read, and it
keeps the build output out.

## Structure

Pages are MDX files in `content/docs`. Each folder is a sidebar category; its `meta.json` orders the
pages, and `content/docs/meta.json` orders the categories. Site name, routes and the repository for
"Edit on GitHub" links are in `lib/shared.ts`.

## Writing pages

- **Teach, then reference.** Open with what the feature is for, show the smallest example that runs,
  then build it up one step at a time. Options tables and edge cases go at the end of the page.
- **One running example.** The Overview pages build one app (cats); later pages reuse it where they can.
- **Name the file** of every code block that belongs in one: ` ```ts title="src/cats/cats.controller.ts" `.
- **Only what exists.** Every API on a page is in `packages/*/src`; non-trivial examples are
  type-checked before they're published. Adapt examples from `test/`, `samples/` and `tutorials/` where possible.
- **Stand alone.** Describe bunavel on its own terms, without comparisons to other frameworks. Mention
  another framework only where bunavel interoperates with it.
- **Callouts:** `<Callout title="Hint">` for tips, `<Callout type="warn">` for pitfalls.
- **Components** available without importing: `Callout`, `Cards`/`Card`, `Tabs`/`Tab`,
  `Steps`/`Step`, `Files`/`Folder`/`File`, `Accordions`/`Accordion`, `TypeTable`.
- **MDX syntax:** outside code, `{`, `}` and `<` start expressions and JSX, so put them in backticks.
- **Links** are absolute (`/docs/overview/guards`) and point at pages that exist.
- Every page has a `title` and a one-sentence `description` in its frontmatter.
