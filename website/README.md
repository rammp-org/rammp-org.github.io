# RAMMP docs site

[Nextra](https://nextra.site) (docs theme) + Next.js, statically exported and
deployed to GitHub Pages at <https://rammp-org.github.io> by
`.github/workflows/docs.yml` on every push to `main` that touches `website/`.

Content lives in `content/` as MDX; `_meta.js` files control sidebar order and
titles.

```bash
npm install
npm run dev                          # http://localhost:3000
npm run build                        # static export -> out/ (+ pagefind index)
DOCS_BASE_PATH= npm run build && npm start   # preview (basePath is already empty)
```

Note: `zod` is pinned to 4.1.x via `overrides` — nextra-theme-docs 4.6 breaks
on newer zod.

## Docs from other repos

`npm run compose` (part of `dev` and `build`) mounts each repo in
[`../sources.yml`](../sources.yml) at `content/<slug>/`:

| Field | |
|-------|---|
| `repo`, `slug`, `title` | Required. The slug also needs an entry in `content/_meta.js`. |
| `ref` | Branch or tag to publish; default `main`. |
| `path` | What to publish: a folder of pages (default `docs`), or one `.md`/`.mdx` page, which becomes the section's index (a README, say). |
| `exclude` | Paths inside the folder to leave out; default `superpowers`, `AGENTS.md`, `CLAUDE.md`. Each must match something. |
| `assets` | Repo files served at `/<slug>/<name>` (sheppy's `install.sh`). |

In CI each repo is cloned with only `path` and `assets` checked out.
Relative links are resolved against the source repo. A link to a published
page, written with or without `.md`, becomes its site path. A link to
anything else in the repo becomes a GitHub link, or a
raw.githubusercontent.com URL for an image. Published files used from HTML
(`<img src>`) are served from `public/<slug>/`. A target that exists nowhere
is left alone, for `npm run check:links` to report.

Locally, a checkout beside this repo named after its repo (`../sheppy`) is
used instead of a clone. For one named otherwise, set
`DOCS_LOCAL_<SLUG>=<dir>`, e.g. `DOCS_LOCAL_RAMMS=../../ramms npm run dev`.
