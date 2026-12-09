import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const PAGE_EXTENSIONS = new Set(['.md', '.mdx'])

// A source repo's docs link to each other the way GitHub renders them:
// `[text](interface.md#speed-scale)`, relative to the linking file. On the site
// every page is a directory (`trailingSlash: true`), so a relative link left
// alone resolves from inside the page's own directory and misses. Rewrite each
// one to the site path the composed page gets, and leave the source docs
// GitHub-friendly.
//
// Given a mount (see describeMount; compose always passes one), a relative
// target is resolved against the source repo, and HTML `src` and `href`
// attributes are rewritten too:
// - a link that already lands on a published page from the page's URL, the
//   way Nextra-style docs write them, is left alone;
// - a published page, named with or without .md/.mdx, becomes its site path;
// - a published file (an image, say) used from HTML or by a plain link is
//   served from public/<slug>/, and recorded in mount.linked for compose to
//   copy there. A Markdown image of one stays relative, made to start with
//   ./ so that Nextra imports it from the copied file;
// - any other file or folder in the repo, outside the mounted path or
//   excluded from it, becomes a GitHub link (a raw.githubusercontent.com URL
//   for an image), since it is not on the site;
// - a target that exists nowhere is left alone, so the link check still
//   reports it.

function isRelativeTarget(target) {
  if (target === '' || target.startsWith('/') || target.startsWith('#') || target.startsWith('?')) return false
  return !(/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//'))
}

function isRelativePage(target) {
  return isRelativeTarget(target) && PAGE_EXTENSIONS.has(path.posix.extname(target))
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/')
}

// The site path of a page at relPath (posix) inside a section's content.
export function pageSitePath(slug, relPath) {
  const withoutExt = relPath.slice(0, -path.posix.extname(relPath).length)
  const parts = withoutExt.split('/').filter(part => part !== '' && part !== '.')
  if (parts.at(-1) === 'index') parts.pop()
  return `/${[slug, ...parts].join('/')}/`
}

export function sitePathFor(slug, pageRelPath, target) {
  const pageDir = path.posix.dirname(toPosix(pageRelPath))
  const resolved = path.posix.normalize(path.posix.join(pageDir, target))
  if (resolved.startsWith('..')) return null // points outside docs/: nothing on the site
  return pageSitePath(slug, resolved)
}

// What a link in one source's pages can point at.
//   root     the mounted path in the repo: a folder, or one page (isFile)
//   copied   posix paths of the files compose copied, relative to the section
//   files    every file in the repo (posix paths), from `git ls-files`
export function describeMount({ slug, repo, ref, root, isFile, copied, files }) {
  const pages = new Map() // repo path -> site path
  const assets = new Set() // repo paths of the published files that are not pages
  for (const rel of copied) {
    const repoPath = isFile ? root : `${root}/${rel}`
    if (PAGE_EXTENSIONS.has(path.posix.extname(rel).toLowerCase())) pages.set(repoPath, pageSitePath(slug, rel))
    else assets.add(repoPath)
  }
  // What compose copied exists even when the listing missed it (a file not
  // yet added in a local checkout).
  const fileSet = new Set([...files, ...pages.keys(), ...assets])
  const dirs = new Set()
  for (const file of fileSet) {
    const parts = file.split('/')
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
  }
  const sitePaths = new Set(pages.values())
  return { slug, repo, ref, root, isFile, pages, sitePaths, assets, files: fileSet, dirs, linked: new Set() }
}

export function pageRepoPath(mount, pageRelPath) {
  return mount.isFile ? mount.root : `${mount.root}/${toPosix(pageRelPath)}`
}

function splitTarget(target) {
  const cut = target.search(/[?#]/)
  return cut === -1 ? [target, ''] : [target.slice(0, cut), target.slice(cut)]
}

function encodePath(repoPath) {
  return repoPath.split('/').map(encodeURIComponent).join('/')
}

function githubUrl(mount, repoPath, kind) {
  const where = repoPath === '' ? '' : `/${encodePath(repoPath)}`
  if (kind === 'raw') return `https://raw.githubusercontent.com/${mount.repo}/${mount.ref}${where}`
  return `https://github.com/${mount.repo}/${kind}/${mount.ref}${where}`
}

// Nextra-style links are written relative to the page's URL, not its file:
// `../tui` in cli.mdx, served at /sheppy/cli/, means /sheppy/tui/. One that
// already lands on a published page works as written, and must not be
// re-resolved from the file, where it could name something else.
export function reachesPageAsWritten(mount, fromRepoPath, file) {
  const here = mount.pages.get(fromRepoPath)
  if (here === undefined) return false
  const landing = path.posix.normalize(path.posix.join(here, file)).replace(/\/?$/, '/')
  return mount.sitePaths.has(landing)
}

function lookupPage(pages, resolved) {
  for (const candidate of [resolved, `${resolved}.md`, `${resolved}.mdx`, `${resolved}/index.md`, `${resolved}/index.mdx`]) {
    if (pages.has(candidate)) return pages.get(candidate)
  }
  return undefined
}

// Where a relative target written in the page at fromRepoPath should point on
// the site, or null to leave it as written. kind is 'link', 'image' (a
// Markdown image) or 'source' (an HTML src).
export function resolveTarget(mount, fromRepoPath, target, kind) {
  const [file, suffix] = splitTarget(target)
  if (!isRelativeTarget(file)) return null
  let decoded = file
  try {
    decoded = decodeURI(file)
  } catch {
    // Not valid percent-encoding: look it up as written.
  }
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fromRepoPath), decoded)).replace(/\/+$/, '')
  if (kind === 'link' && reachesPageAsWritten(mount, fromRepoPath, file)) return null
  if (resolved === '..' || resolved.startsWith('../')) return null // outside the repo
  if (resolved === '.' || resolved === '') return `${githubUrl(mount, '', 'tree')}${suffix}`

  if (kind === 'link') {
    const page = lookupPage(mount.pages, resolved)
    if (page !== undefined) return `${page}${suffix}`
  }
  if (mount.assets.has(resolved)) {
    // Nextra imports a Markdown image by its path, and `images/x.png` would
    // be taken for a package: keep it relative, as `./images/x.png`.
    if (kind === 'image') return file.startsWith('.') ? null : `./${file}${suffix}`
    mount.linked.add(resolved)
    return `/${mount.slug}/${encodePath(resolved.slice(mount.root.length + 1))}${suffix}`
  }
  if (mount.files.has(resolved)) return `${githubUrl(mount, resolved, kind === 'link' ? 'blob' : 'raw')}${suffix}`
  if (mount.dirs.has(resolved)) return `${githubUrl(mount, resolved, 'tree')}${suffix}`
  return null
}

// Fenced code blocks, which may be indented inside a list item.
const FENCE = /(^[ \t]*(?:```|~~~)[\s\S]*?^[ \t]*(?:```|~~~)[ \t]*$)/m
// Inline code spans, which do not cross a blank line.
const INLINE_CODE = /(`+)((?:(?!\n[ \t]*\n)[\s\S])*?)(?<!`)\1(?!`)/g
// Inline links and images: `](target)` and `](target "title")`.
const INLINE = /\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g
// Reference definitions: `[id]: target` at the start of a line.
const DEFINITION = /^(\[[^\]]+\]:[ \t]+)(\S+)/gm
// An HTML (or JSX) start tag, and the src and href attributes in one.
const TAG = /<[A-Za-z][\w:-]*(?:\s[^<>]*)?>/g
const ATTRIBUTE = /(\s(src|href)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi

export function rewriteLinks(text, slug, pageRelPath, mount) {
  // Leave fenced code blocks alone: a link inside one is an example, not a link.
  return text
    .split(FENCE)
    .map((chunk, index) => (index % 2 === 1 ? chunk : rewriteChunk(chunk, slug, pageRelPath, mount)))
    .join('')
}

function inlineCodeRanges(text) {
  return [...text.matchAll(INLINE_CODE)].map(match => [match.index, match.index + match[0].length])
}

function inside(ranges, offset) {
  return ranges.some(([start, end]) => offset >= start && offset < end)
}

// Whether the `]` at closeIndex closes the alt text of an image, `![alt]`,
// rather than the text of a link, as in the badge `[![alt](a.png)](b.md)`.
function closesImage(text, closeIndex) {
  let depth = 0
  for (let i = closeIndex; i >= 0; i--) {
    if (text[i] === ']') depth++
    else if (text[i] === '[' && --depth === 0) return text[i - 1] === '!'
  }
  return false
}

function rewriteChunk(text, slug, pageRelPath, mount) {
  const fromRepoPath = mount ? pageRepoPath(mount, pageRelPath) : null
  const rewrite = (target, kind) => {
    if (mount) return resolveTarget(mount, fromRepoPath, target, kind)
    const [file, fragment = ''] = splitFragment(target)
    if (!isRelativePage(file)) return null
    const sitePath = sitePathFor(slug, pageRelPath, file)
    return sitePath === null ? null : `${sitePath}${fragment}`
  }

  const code = inlineCodeRanges(text)
  let out = text.replace(INLINE, (match, target, title, offset) => {
    if (inside(code, offset)) return match
    const rewritten = rewrite(target, closesImage(text, offset) ? 'image' : 'link')
    return rewritten === null ? match : `](${rewritten}${title})`
  })
  out = out.replace(DEFINITION, (match, prefix, target) => {
    const rewritten = rewrite(target, 'link')
    return rewritten === null ? match : `${prefix}${rewritten}`
  })
  if (!mount) return out

  const codeNow = inlineCodeRanges(out)
  return out.replace(TAG, (tag, offset) => {
    if (inside(codeNow, offset)) return tag
    return tag.replace(ATTRIBUTE, (attribute, lead, name, doubleQuoted, singleQuoted) => {
      const quote = doubleQuoted !== undefined ? '"' : "'"
      const target = doubleQuoted ?? singleQuoted
      const rewritten = resolveTarget(mount, fromRepoPath, target, name.toLowerCase() === 'src' ? 'source' : 'link')
      return rewritten === null ? attribute : `${lead}${quote}${rewritten}${quote}`
    })
  })
}

// Every link target in a page that rewriteLinks (given a mount) would look
// at, as written: { target, kind, index }, with kind as for resolveTarget and
// index the target's offset in text. scripts/check-source-docs.mjs checks
// each one.
export function linksIn(text) {
  const links = []
  let base = 0
  text.split(FENCE).forEach((chunk, index) => {
    if (index % 2 === 0) {
      const code = inlineCodeRanges(chunk)
      for (const match of chunk.matchAll(INLINE)) {
        if (inside(code, match.index)) continue
        links.push({ target: match[1], kind: closesImage(chunk, match.index) ? 'image' : 'link', index: base + match.index + 2 })
      }
      for (const match of chunk.matchAll(DEFINITION)) {
        links.push({ target: match[2], kind: 'link', index: base + match.index + match[1].length })
      }
      for (const tag of chunk.matchAll(TAG)) {
        if (inside(code, tag.index)) continue
        for (const attribute of tag[0].matchAll(ATTRIBUTE)) {
          links.push({
            target: attribute[3] ?? attribute[4],
            kind: attribute[2].toLowerCase() === 'src' ? 'source' : 'link',
            index: base + tag.index + attribute.index + attribute[1].length + 1
          })
        }
      }
    }
    base += chunk.length
  })
  return links.sort((a, b) => a.index - b.index)
}

function splitFragment(target) {
  const hash = target.indexOf('#')
  return hash === -1 ? [target, ''] : [target.slice(0, hash), target.slice(hash)]
}

export async function rewriteLinksIn(dir, slug, mount) {
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !PAGE_EXTENSIONS.has(path.extname(entry.name))) continue
    const file = path.join(entry.parentPath, entry.name)
    const text = await readFile(file, 'utf8')
    const rewritten = rewriteLinks(text, slug, path.relative(dir, file), mount)
    if (rewritten !== text) await writeFile(file, rewritten)
  }
}
