// Checks a source repo's docs before they reach the site: run in the source
// repo's pull requests (see .github/workflows/check-source-docs.yml), it
// resolves every link in the mounted folder the way compose does and fails on
//
// - a relative link or image that resolves to nothing, which compose leaves
//   as written and the site's link check (or the Next build) then fails on;
// - a #fragment that names no heading on the page it points at, slugged the
//   way Nextra does it (github-slugger);
// - an absolute https://rammp-org.github.io/ link, which the site's link
//   check reports as stale;
// - an exclude pattern in sources.yml that matches nothing, which stops
//   compose.
//
// It needs no Next build, and nothing beyond Node and git (plus yaml, to read
// sources.yml from the command line).
//
//   node scripts/check-source-docs.mjs --repo owner/name --dir <checkout> [--path doc]
//
// The repo's entry in sources.yml gives the mounted path, slug and exclusions;
// --path must agree with it. A repo not listed yet (getting ready to be
// mounted) is checked at --path, with its name as the slug.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describeMount, linksIn, pageRepoPath, reachesPageAsWritten, resolveTarget } from './rewrite-links.mjs'

const PAGE_EXTENSIONS = new Set(['.md', '.mdx'])
const SITE_URL = /^(?:https?:)?\/\/rammp-org\.github\.io(?:[/?#]|$)/i
const DEFAULT_EXCLUDE = ['superpowers', 'AGENTS.md', 'CLAUDE.md']

// github-slugger 2 (what Nextra uses for heading ids): lower-case, drop the
// characters in these Unicode categories (except letters, space and "-"),
// then turn each space into "-".
const SLUG_STRIP = /(?![ -])(?!\p{Alphabetic})[\p{No}\p{Pe}\p{Pf}\p{Pi}\p{Ps}\p{Po}\p{Pd}\p{S}\p{Cc}\p{Co}\p{Cf}\p{Cn}\p{Z}]/gu

export function slug(value) {
  return value.toLowerCase().replace(SLUG_STRIP, '').replace(/ /g, '-')
}

// github-slugger's BananaSlug: a repeated slug gets -1, -2, ...
export function createSlugger() {
  const occurrences = Object.create(null)
  return value => {
    const original = slug(value)
    let result = original
    while (Object.hasOwn(occurrences, result)) {
      occurrences[original]++
      result = `${original}-${occurrences[original]}`
    }
    occurrences[result] = 0
    return result
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name) => {
    if (name[0] === '#') {
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    return ENTITIES[name.toLowerCase()] ?? match
  })
}

// The text of a heading's inline Markdown, as Nextra flattens it (the values
// of its text and code nodes): code spans verbatim, link text without the
// target, images and tags dropped (a tag's content kept), emphasis markers
// and backslash escapes removed.
export function headingText(inline) {
  const parts = []
  let rest = inline
  const CODE = /(`+)([\s\S]*?[^`])\1(?!`)/
  for (let match = CODE.exec(rest); match; match = CODE.exec(rest)) {
    parts.push(plainText(rest.slice(0, match.index)))
    let code = match[2]
    if (/^ [\s\S]* $/.test(code) && code.trim() !== '') code = code.slice(1, -1)
    parts.push(code)
    rest = rest.slice(match.index + match[0].length)
  }
  parts.push(plainText(rest))
  return parts.join('').trim()
}

function plainText(text) {
  const escaped = []
  return decodeEntities(
    text
      .replace(/\\([!-/:-@[-`{-~])/g, (_, char) => `\u0000${escaped.push(char) - 1}\u0000`)
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
      .replace(/<((?:https?|mailto):[^>\s]+)>/gi, '$1')
      .replace(/<\/?[A-Za-z][^<>]*>/g, '')
      .replace(/\*+|~~/g, '')
      .replace(/(^|[^\p{L}\p{N}])_+|_+(?=[^\p{L}\p{N}]|$)/gu, '$1')
  ).replace(/\u0000(\d+)\u0000/g, (_, n) => escaped[Number(n)])
}

const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})/
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/
const NOT_PARAGRAPH = /^\s*(?:[-*+>|#<]|\d+[.)]\s|$)/
const CUSTOM_ID = /\s*\[#([^]+?)]\s*$/
const ID_ATTRIBUTE = /<[A-Za-z][\w:-]*\s[^<>]*?\b(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const SUMMARY = /<summary(?:\s[^<>]*)?>([\s\S]*?)<\/summary>/gi

// The ids a page's headings get, and any id or name attribute in its HTML.
// nextra: true slugs as Nextra does (a page's h1 is its title and gets no id;
// a heading may set its own with `## Text [#id]`; a <summary> gets one too).
// nextra: false slugs as GitHub renders the file. Either way a link to the
// h1's slug is accepted: it lands on the page.
export function anchorsOf(text, { nextra = true } = {}) {
  const anchors = new Set()
  const next = createSlugger()
  const lines = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').split(/\r?\n/)
  let fence = null
  let previous = null // the line before, while it could be a setext heading's text
  let comment = false
  const heading = (depth, raw) => {
    const custom = nextra ? CUSTOM_ID.exec(raw) : null
    const value = headingText(custom ? raw.slice(0, custom.index) : raw)
    if (depth === 1) anchors.add(slug(value))
    if (depth === 1 && nextra) return
    anchors.add(next(custom ? custom[1] : value))
  }
  for (let line of lines) {
    if (fence) {
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null
      continue
    }
    if (comment) {
      const end = line.indexOf('-->')
      if (end === -1) continue
      comment = false
      line = line.slice(end + 3)
    }
    if (line.includes('<!--')) {
      line = line.replace(/<!--[\s\S]*?-->/g, '')
      const start = line.indexOf('<!--')
      if (start !== -1) {
        comment = true
        line = line.slice(0, start)
      }
      if (!line.trim()) {
        previous = null
        continue
      }
    }
    const open = FENCE_OPEN.exec(line)
    if (open) {
      fence = open[1]
      previous = null
      continue
    }
    const visible = line.replace(/`[^`\n]*`/g, '')
    for (const match of visible.matchAll(ID_ATTRIBUTE)) anchors.add(match[1] ?? match[2])
    if (nextra) for (const match of visible.matchAll(SUMMARY)) anchors.add(next(headingText(match[1])))
    const atx = ATX.exec(line)
    if (atx) {
      heading(atx[1].length, atx[2] ?? '')
      previous = null
      continue
    }
    const setext = SETEXT.exec(line)
    if (setext && previous !== null) {
      heading(setext[1][0] === '=' ? 1 : 2, previous.trim())
      previous = null
      continue
    }
    previous = NOT_PARAGRAPH.test(line) || /^ {4}/.test(line) ? null : line
  }
  return anchors
}

function walk(dir) {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name)
    return statSync(full).isDirectory() ? walk(full) : [full]
  })
}

function excludeMatch(relPosix, pattern) {
  const rel = relPosix.toLowerCase()
  const pat = pattern.toLowerCase()
  return rel === pat || rel.startsWith(`${pat}/`)
}

// Every file in the checkout, as compose's repoFiles lists it. A sparse
// checkout lists the whole tree.
function gitFiles(repoDir) {
  try {
    return execFileSync('git', ['-C', repoDir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024
    }).split('\0').filter(Boolean)
  } catch {
    return []
  }
}

function lineOf(text, index) {
  let line = 1
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) line++
  return line
}

function splitTarget(target) {
  const cut = target.search(/[?#]/)
  if (cut === -1) return [target, '']
  const hash = target.indexOf('#')
  return [target.slice(0, cut), hash === -1 ? '' : target.slice(hash + 1)]
}

function decoded(text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

// source: { repo, slug, path, exclude } (as sources.mjs normalizes an entry;
// ref is irrelevant here). repoDir: a checkout of the repo, which may be
// sparse as long as the mounted path is there. files: the repo's file list
// (default: git ls-files in repoDir). Returns { problems, pages, links,
// fragments }: the problems found, each { file, line, target, message } with
// file a path in the repo, and how many pages, links and fragments it read.
export function checkSourceDocs({ repoDir, source, files = gitFiles(repoDir) }) {
  const problems = []
  const stats = { problems, pages: 0, links: 0, fragments: 0 }
  const root = source.path
  const abs = path.join(repoDir, ...root.split('/'))
  if (!existsSync(abs)) {
    problems.push({ file: root, line: 0, target: '', message: `${root} does not exist: the site mounts ${source.repo}'s ${root}` })
    return stats
  }
  const isFile = statSync(abs).isFile()
  if (isFile && !PAGE_EXTENSIONS.has(path.extname(abs).toLowerCase())) {
    problems.push({ file: root, line: 0, target: '', message: `${root} is a file but not a .md or .mdx page` })
    return stats
  }

  // What compose would copy (a page mount becomes the section's index).
  let copied
  if (isFile) {
    copied = [`index${path.extname(abs).toLowerCase()}`]
  } else {
    const exclude = source.exclude ?? DEFAULT_EXCLUDE
    const all = walk(abs).map(file => path.relative(abs, file).split(path.sep).join('/'))
    copied = all.filter(rel => !exclude.some(pattern => excludeMatch(rel, pattern)))
    for (const pattern of exclude) {
      if (!all.some(rel => excludeMatch(rel, pattern))) {
        problems.push({ file: root, line: 0, target: pattern, message: `sources.yml excludes "${pattern}", which matches nothing in ${root}: compose stops on it` })
      }
    }
  }
  const mount = describeMount({ slug: source.slug, repo: source.repo, ref: 'main', root, isFile, copied, files })
  const pageAt = new Map([...mount.pages].map(([repoPath, sitePath]) => [sitePath, repoPath]))
  const githubPrefix = `https://github.com/${source.repo}/blob/main/`

  const anchorCache = new Map()
  const anchorsAt = (repoPath, nextra) => {
    const key = `${nextra}:${repoPath}`
    if (!anchorCache.has(key)) {
      const file = path.join(repoDir, ...repoPath.split('/'))
      anchorCache.set(key, existsSync(file) ? anchorsOf(readFileSync(file, 'utf8'), { nextra }) : null)
    }
    return anchorCache.get(key)
  }

  for (const rel of copied.filter(file => PAGE_EXTENSIONS.has(path.extname(file).toLowerCase()))) {
    const fromRepoPath = pageRepoPath(mount, rel)
    const text = readFileSync(path.join(repoDir, ...fromRepoPath.split('/')), 'utf8')
    stats.pages++
    for (const { target, kind, index } of linksIn(text)) {
      stats.links++
      const report = message => problems.push({ file: fromRepoPath, line: lineOf(text, index), target, message })
      // The page a fragment must be found on: a repo path, and whether it is
      // read as Nextra renders it (a site page) or as GitHub does.
      const checkFragment = (fragment, repoPath, nextra) => {
        if (!fragment) return
        const anchors = anchorsAt(repoPath, nextra)
        if (anchors === null) return // not in this checkout: nothing to check against
        stats.fragments++
        if (!anchors.has(decoded(fragment))) {
          const where = repoPath === fromRepoPath ? 'this page' : repoPath
          report(`no heading on ${where} has the id "${decoded(fragment)}"`)
        }
      }

      if (SITE_URL.test(target)) {
        report('links the site by its absolute URL: write a relative .md link (the site check reports these as stale)')
        continue
      }
      const rewritten = resolveTarget(mount, fromRepoPath, target, kind)
      if (rewritten === null) {
        const [file, fragment] = splitTarget(target)
        if (target.startsWith('#')) {
          if (kind === 'link') checkFragment(fragment, fromRepoPath, true)
          continue
        }
        if (target.startsWith(`/${source.slug}/`) || target === `/${source.slug}`) {
          const sitePath = file.replace(/\/?$/, '/')
          if (pageAt.has(sitePath)) checkFragment(fragment, pageAt.get(sitePath), true)
          else if (![...mount.assets].some(asset => `/${source.slug}/${asset.slice(root.length + 1)}` === decoded(file))) {
            report(`${file} is no page of /${source.slug}/`)
          }
          continue
        }
        if (/^([a-z][a-z0-9+.-]*:|\/|\?)/i.test(target)) continue // another site, or a hub page
        if (kind === 'link' && reachesPageAsWritten(mount, fromRepoPath, file)) {
          const landing = path.posix.normalize(path.posix.join(mount.pages.get(fromRepoPath), file)).replace(/\/?$/, '/')
          checkFragment(fragment, pageAt.get(landing), true)
          continue
        }
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fromRepoPath), decoded(file)))
        if (kind === 'image' && mount.assets.has(resolved)) continue // a Markdown image compose copies
        if (resolved === '..' || resolved.startsWith('../')) report('leaves the repo: nothing there to link to')
        else report(`${resolved} is not in the repo`)
        continue
      }
      const [file, fragment] = splitTarget(rewritten)
      if (pageAt.has(file)) {
        if (kind === 'link') checkFragment(fragment, pageAt.get(file), true)
      } else if (rewritten.startsWith(githubPrefix) && kind === 'link') {
        const repoPath = decoded(file.slice(githubPrefix.length))
        if (PAGE_EXTENSIONS.has(path.posix.extname(repoPath).toLowerCase())) checkFragment(fragment, repoPath, false)
      }
    }
  }
  return stats
}

export function formatProblem({ file, line, target, message }) {
  return `${file}${line ? `:${line}` : ''}: ${target ? `${target}: ` : ''}${message}`
}

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const match = /^--([\w-]+)$/.exec(argv[i])
    if (!match || i + 1 >= argv.length) throw new Error(`unexpected argument ${argv[i]}`)
    args[match[1]] = argv[++i]
  }
  return args
}

// The repo's entry in sources.yml, or one made from --path.
async function sourceFor(args) {
  let loadSources
  try {
    ({ loadSources } = await import(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'sources.mjs')).href))
  } catch (error) {
    // Without yaml installed (a quick local run): take the mount from the
    // command line, --slug and --exclude (comma-separated) included.
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || !args.path) throw error
    console.log('sources.yml unread (no yaml package): checking the mount the arguments describe')
    return {
      repo: args.repo,
      slug: args.slug ?? args.repo.split('/')[1],
      path: args.path.replace(/\/+$/, ''),
      exclude: args.exclude === undefined ? DEFAULT_EXCLUDE : args.exclude.split(',').filter(Boolean)
    }
  }
  const sourcesFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'sources.yml')
  const listed = (await loadSources(sourcesFile)).find(source => source.repo.toLowerCase() === args.repo.toLowerCase())
  if (listed) {
    if (args.path && args.path.replace(/\/+$/, '') !== listed.path) {
      throw new Error(`${args.repo} is mounted from ${listed.path} in sources.yml, not ${args.path}: make the caller's path agree`)
    }
    return listed
  }
  if (!args.path) throw new Error(`${args.repo} is not in sources.yml: pass --path`)
  console.log(`${args.repo} is not in sources.yml yet: checking ${args.path} as /${args.repo.split('/')[1]}/`)
  return { repo: args.repo, slug: args.repo.split('/')[1], path: args.path.replace(/\/+$/, ''), exclude: DEFAULT_EXCLUDE }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.repo || !args.dir) throw new Error('usage: check-source-docs.mjs --repo owner/name --dir <checkout> [--path <mounted path>]')
  const source = await sourceFor(args)
  if (args['print-path']) {
    console.log(source.path)
    return
  }
  const { problems, pages, links, fragments } = checkSourceDocs({ repoDir: path.resolve(args.dir), source })
  console.log(`${pages} pages, ${links} links, ${fragments} of them to a heading on a page here`)
  for (const problem of problems) {
    console.error(formatProblem(problem))
    if (process.env.GITHUB_ACTIONS) {
      const where = problem.line ? `file=${problem.file},line=${problem.line}` : `file=${problem.file}`
      console.log(`::error ${where}::${`${problem.target ? `${problem.target}: ` : ''}${problem.message}`.replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}`)
    }
  }
  if (problems.length > 0) {
    console.error(`${problems.length} problem(s) in ${source.repo}'s ${source.path}: the docs site at /${source.slug}/ would not build or would link nowhere`)
    process.exit(1)
  }
  console.log(`${source.repo}'s ${source.path}: links and anchors ok (published at /${source.slug}/)`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message)
    process.exit(1)
  })
}
