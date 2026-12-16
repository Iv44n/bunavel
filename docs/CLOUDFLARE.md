# Deploying to Cloudflare Pages

The site is fully static. `bun run build` runs `next build` with `output: 'export'`, then
`scripts/postbuild.ts`. The result is `out/`, which Cloudflare Pages serves at https://bunavel.com.

## What the build writes

| Path in `out/`                               | URL                                   |
| -------------------------------------------- | ------------------------------------- |
| `index.html`, `docs/<page>.html`, `blog/...` | `/`, `/docs/<page>`, `/blog/<slug>`   |
| `docs/<page>.md`, `docs.md`                  | the Markdown copy of each docs page   |
| `api/search`                                 | the search index the dialog downloads |
| `og/docs/<page>/image.png`, `og/blog/...`    | Open Graph cards                      |
| `blog/rss.xml`, `llms.txt`, `llms-full.txt`  | the feed and the files for LLMs       |
| `_redirects`                                 | 301s for moved pages (not served)     |
| `_headers`                                   | response headers (not served)         |

- `_redirects` is written from `lib/redirects.mjs`. Add a moved page to that list. `next dev` reads
  the same list.
- `_headers` comes from `public/_headers`. It caches `/_next/static/*` for a year and sets the
  content type of the search index, the Markdown copies and the llms files.
- Pages serves `docs/x.html` at `/docs/x` and redirects `/docs/x.html` and `/docs/x/` to it. This is
  why `trailingSlash` is `false`.

## What a static site can't do

- **Markdown by `Accept` header.** The old `proxy.ts` answered `Accept: text/markdown` on a page URL
  with the page's Markdown. Nothing runs at request time now, so it's gone. Each page links its copy
  with `<link rel="alternate" type="text/markdown">`, and `/docs/<page>.md` works as before.
- **Search on a server.** The dialog downloads the whole index from `/api/search` once (about 1.5 MB
  compressed) and searches in the browser.

## Pages project settings

Create the project under **Workers & Pages** > **Create application** > **Pages** > **Import an
existing Git repository**, then:

| Setting                | Value                                              |
| ---------------------- | -------------------------------------------------- |
| Framework preset       | None                                               |
| Production branch      | `main`                                             |
| Root directory         | `docs`                                             |
| Build command          | `bun install --frozen-lockfile && bun run build`   |
| Build output directory | `out`                                              |
| Build system version   | Version 3 (latest)                                 |
| Build watch paths      | Include `docs/*` (only docs changes start a build) |

Environment variables (**Settings** > **Variables and Secrets**, for Production and Preview):

| Variable                  | Value                 | Why                                                       |
| ------------------------- | --------------------- | --------------------------------------------------------- |
| `SITE_URL`                | `https://bunavel.com` | Absolute URLs in the feed and the Open Graph tags         |
| `BUN_VERSION`             | `1.4.5`               | The Bun of the repository's `packageManager`              |
| `SKIP_DEPENDENCY_INSTALL` | `1`                   | Pages skips its own install; the build command runs Bun's |

The build image preinstalls Bun and takes any version through `BUN_VERSION`. With
`SKIP_DEPENDENCY_INSTALL`, the install is the `bun install --frozen-lockfile` in the build command,
so it uses `docs/bun.lock` exactly. `next build` itself runs on the image's Node.js (22 on v3), which
Next.js 16 supports. Set `NODE_VERSION` to pin another one.

`SITE_URL` defaults to `https://bunavel.com` in `lib/shared.ts`. Setting it anyway keeps preview
builds from pointing anywhere else by accident.

## Custom domain

The `bunavel.com` nameservers are already on Cloudflare, so Pages creates the DNS records itself.

1. In the Pages project, open **Custom domains** > **Set up a custom domain**.
2. Enter `bunavel.com` and select **Continue**, then **Activate domain**. Pages adds a proxied CNAME
   for the apex.
3. Redirect `www` to the apex. `_redirects` can't match a host, so use a Bulk Redirect:
   1. Go to **Bulk Redirects** and create a list with one entry: source `www.bunavel.com`, target
      `https://bunavel.com`, status `301`. Tick **Preserve query string**, **Subpath matching**,
      **Preserve path suffix** and **Include subdomains**.
   2. Create a Bulk Redirect Rule that uses the list.
   3. In the zone's **DNS**, add a proxied `A` record for `www` pointing at `192.0.2.1`. The
      redirect answers before the address is used.
4. Check with `curl -I https://www.bunavel.com/docs` (a 301 to `https://bunavel.com/docs`) and
   `curl -I https://bunavel.com/docs/application/redis` (a 301 to `/docs/data/redis`).

Avoid Cache Rules on the zone for HTML paths. Pages already caches each deploy, and a zone cache can
serve stale pages and skip `_redirects`.

The production deploy also answers at `<project>.pages.dev`. Every page names its `bunavel.com` URL
in `<link rel="canonical">`, so search engines index that one, not the copy. To send the copy
there outright, add a Bulk Redirect from `<project>.pages.dev` to `https://bunavel.com` the same way
as `www`.

## Checking a build locally

```sh
cd docs
bun run build
bun run preview   # wrangler pages dev out: applies _redirects and _headers like Pages
```
