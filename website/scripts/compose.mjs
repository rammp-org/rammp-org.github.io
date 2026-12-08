import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadSources, assertSlugsAreMounted } from './sources.mjs'
import { injectEditUrls } from './edit-url.mjs'
import { describeMount, rewriteLinksIn } from './rewrite-links.mjs'

const websiteDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const repoRoot = path.dirname(websiteDir)
const contentDir = path.join(websiteDir, 'content')
const cacheDir = path.join(websiteDir, '.sources')
const publicDir = path.join(websiteDir, 'public')
const PAGE_EXTENSIONS = new Set(['.md', '.mdx'])

function mountedPath(repoDir, source) {
  return path.join(repoDir, ...(source.path ?? 'docs').split('/'))
}

export function siblingRepoDir(hubDir, source) {
  const name = source.repo.split('/')[1]
  const dir = path.resolve(hubDir, '..', name)
  return existsSync(mountedPath(dir, source)) ? dir : null
}

// A local checkout that is not a sibling named after its repo (ramms-sim
// checked out as ramms, say): DOCS_LOCAL_<SLUG>=<dir>, the slug upper-cased
// with other characters as _, e.g. DOCS_LOCAL_RAMMS=../../ramms. A relative
// dir is taken from the current directory.
export function localEnvName(source) {
  return `DOCS_LOCAL_${source.slug.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
}

export function localRepoDir(source, env = process.env) {
  const name = localEnvName(source)
  if (!env[name]) return null
  const dir = path.resolve(env[name])
  if (!existsSync(mountedPath(dir, source))) {
    throw new Error(`${name}=${env[name]}: there is no ${source.path ?? 'docs'} in ${dir}`)
  }
  return dir
}

// The mounted path in a source checkout: a folder of pages, or one page.
export async function mountOf(repoDir, source) {
  const abs = mountedPath(repoDir, source)
  if (!existsSync(abs)) {
    throw new Error(`${source.repo} has no ${source.path} at ref ${source.ref}`)
  }
  const isFile = (await stat(abs)).isFile()
  if (isFile && !PAGE_EXTENSIONS.has(path.extname(abs).toLowerCase())) {
    throw new Error(`${source.repo}: path ${source.path} is a file but not a .md or .mdx page`)
  }
  if (isFile && !source.excludeIsDefault && source.exclude.length > 0) {
    throw new Error(`${source.repo}: exclude applies to a folder, and path ${source.path} is a page`)
  }
  return { abs, isFile }
}

// Every file in a checkout, tracked or not yet added, as posix paths. A
// sparse clone lists the whole tree although only the mounted path is on disk.
export function repoFiles(repoDir) {
  try {
    const listing = execFileSync('git', ['-C', repoDir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024
    })
    return listing.split('\0').filter(Boolean)
  } catch {
    return [] // not a git checkout: links leaving the mounted path are left alone
  }
}

async function filesUnder(dir) {
  const files = []
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) files.push(path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  }
  return files
}

async function resetDir(dir) {
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
}

function excludeMatch(relPosix, pattern) {
  const rel = relPosix.toLowerCase()
  const pat = pattern.toLowerCase()
  return rel === pat || rel.startsWith(`${pat}/`)
}

async function mirrorDocs(fromDocsDir, toDir, exclude, place) {
  await resetDir(toDir)
  const matchedPatterns = new Set()
  for (const entry of await readdir(fromDocsDir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue
    const from = path.join(entry.parentPath, entry.name)
    const rel = path.relative(fromDocsDir, from)
    const relPosix = rel.split(path.sep).join('/')

    const matchingPattern = exclude.find(pattern => excludeMatch(relPosix, pattern))
    if (matchingPattern) {
      matchedPatterns.add(matchingPattern)
      continue
    }

    const to = path.join(toDir, rel)
    await mkdir(path.dirname(to), { recursive: true })
    await place(from, to)
  }

  const unmatched = exclude.filter(pattern => !matchedPatterns.has(pattern))
  if (unmatched.length > 0) {
    throw new Error(`exclude pattern(s) matched nothing under docs/: ${unmatched.join(', ')}`)
  }
}

export function copyDocs(fromDocsDir, toDir, exclude) {
  return mirrorDocs(fromDocsDir, toDir, exclude, (from, to) => cp(from, to, { recursive: true }))
}

// A source that mounts one page (a README, say) gets it as its section's index.
export async function copyPage(fromFile, toDir) {
  await resetDir(toDir)
  await cp(fromFile, path.join(toDir, `index${path.extname(fromFile).toLowerCase()}`))
}

// Copies the files a source's pages use from HTML, or link to, into
// public/<slug>/ at their paths in the section, where the site serves them.
// rewriteLinks records them in mount.linked (repo paths under mount.root).
export async function copyLinkedFiles(sectionDir, mount, publicDir) {
  for (const repoPath of [...mount.linked].sort()) {
    const rel = repoPath.slice(mount.root.length + 1)
    const to = path.join(publicDir, mount.slug, ...rel.split('/'))
    await mkdir(path.dirname(to), { recursive: true })
    await cp(path.join(sectionDir, ...rel.split('/')), to)
  }
}

export async function copyAssets(sourceRepoDir, source, publicDir) {
  const target = path.join(publicDir, source.slug)
  await rm(target, { recursive: true, force: true })
  if (source.assets.length === 0) return
  await mkdir(target, { recursive: true })
  for (const asset of source.assets) {
    const from = path.join(sourceRepoDir, asset)
    if (!existsSync(from)) {
      throw new Error(`${source.repo} declares asset "${asset}", which does not exist at ref ${source.ref}`)
    }
    await cp(from, path.join(target, path.basename(asset)))
  }
}

// The sparse-checkout patterns for a source: its mounted path and its assets.
export function sparsePatterns(source) {
  return [source.path, ...source.assets].map(repoPath => `/${repoPath}`)
}

// Clones a source with only its mounted path and its assets checked out, and
// no LFS objects: a source repo can hold gigabytes of content around a small
// docs folder (ramms-sim: 2.3 GB at HEAD, 56 MB in doc/). The tree is all
// there, so repoFiles still lists every file.
export function cloneRepo(source, into) {
  const dest = path.join(into, source.slug)
  const options = { stdio: 'inherit', env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' } }
  execFileSync('git', [
    'clone', '--depth=1', '--filter=blob:none', '--no-checkout',
    '--branch', source.ref,
    `https://github.com/${source.repo}.git`, dest
  ], options)
  execFileSync('git', ['-C', dest, 'sparse-checkout', 'set', '--no-cone', ...sparsePatterns(source)], options)
  // A --no-checkout clone has no index yet, so the set alone checks nothing out.
  execFileSync('git', ['-C', dest, 'checkout', '-q'], options)
  return dest
}

export function assertSlugsDontCollideWithHubPages(sources, contentDir) {
  for (const source of sources) {
    for (const ext of ['.mdx', '.md']) {
      const hubPage = path.join(contentDir, `${source.slug}${ext}`)
      if (existsSync(hubPage)) {
        throw new Error(
          `sources.yml slug "${source.slug}" collides with hub-owned page ` +
          `website/content/${source.slug}${ext} — composing it would overwrite hub content`
        )
      }
    }
  }
}

export async function compose() {
  const sources = await loadSources(path.join(repoRoot, 'sources.yml'))
  const { default: meta } = await import(pathToFileURL(path.join(contentDir, '_meta.js')).href)
  assertSlugsAreMounted(sources, Object.keys(meta))
  assertSlugsDontCollideWithHubPages(sources, contentDir)

  await rm(cacheDir, { recursive: true, force: true })

  for (const source of sources) {
    const target = path.join(contentDir, source.slug)
    const local = process.env.CI ? null : (localRepoDir(source) ?? siblingRepoDir(repoRoot, source))
    const sourceRepo = local ?? cloneRepo(source, cacheDir)
    const { abs, isFile } = await mountOf(sourceRepo, source)

    if (local) {
      console.log(`compose: ${source.slug} <- ${abs} (local)`)
    } else {
      console.log(`compose: ${source.slug} <- ${source.repo}@${source.ref}:${source.path}`)
    }

    if (isFile) await copyPage(abs, target)
    else await copyDocs(abs, target, source.exclude)
    const mount = describeMount({
      slug: source.slug,
      repo: source.repo,
      ref: source.ref,
      root: source.path,
      isFile,
      copied: await filesUnder(target),
      files: repoFiles(sourceRepo)
    })
    await rewriteLinksIn(target, source.slug, mount)
    await injectEditUrls(target, source, { isFile })
    await copyAssets(sourceRepo, source, publicDir)
    await copyLinkedFiles(target, mount, publicDir)
  }
}

if (import.meta.filename === process.argv[1]) {
  await compose()
}
