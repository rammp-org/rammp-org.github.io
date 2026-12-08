import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'

const DEFAULT_EXCLUDE = ['superpowers', 'AGENTS.md', 'CLAUDE.md']
const DEFAULT_PATH = 'docs'
const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/
// A path inside the source repo: segments of word characters, dots and
// dashes, joined by "/". No leading "/", no "." or ".." segments.
const PATH_PATTERN = /^[\w.-]+(\/[\w.-]+)*$/

function validMountPath(mountPath) {
  return typeof mountPath === 'string' &&
    PATH_PATTERN.test(mountPath) &&
    !mountPath.split('/').some(part => part === '.' || part === '..')
}

export function normalizeSources(raw) {
  if (!Array.isArray(raw)) {
    throw new Error('sources.yml must contain a list of sources')
  }
  const seen = new Set()
  return raw.map((entry, index) => {
    for (const key of ['repo', 'slug', 'title']) {
      if (!entry?.[key]) {
        throw new Error(`sources.yml entry ${index}: missing "${key}"`)
      }
    }
    if (!REPO_PATTERN.test(entry.repo)) {
      throw new Error(`sources.yml entry ${index}: repo "${entry.repo}" must be "owner/name"`)
    }
    if (!/^[\w.-]+$/.test(entry.slug) || entry.slug === '.' || entry.slug === '..') {
      throw new Error(`sources.yml entry ${index}: slug "${entry.slug}" must be a single path segment`)
    }
    if (seen.has(entry.slug)) {
      throw new Error(`sources.yml entry ${index}: duplicate slug "${entry.slug}"`)
    }
    seen.add(entry.slug)
    const mountPath = entry.path ?? DEFAULT_PATH
    if (!validMountPath(mountPath)) {
      throw new Error(
        `sources.yml entry ${index}: path "${mountPath}" must be a path inside the repo, ` +
        'such as "doc" or "README.md"'
      )
    }
    return {
      repo: entry.repo,
      slug: entry.slug,
      title: entry.title,
      ref: entry.ref ?? 'main',
      // The folder whose pages are published (the default, docs), or a single
      // page, published as the section's index.
      path: mountPath,
      assets: entry.assets ?? [],
      exclude: entry.exclude ?? DEFAULT_EXCLUDE,
      excludeIsDefault: entry.exclude === undefined
    }
  })
}

export function assertSlugsAreMounted(sources, metaKeys) {
  const missing = sources.map(source => source.slug).filter(slug => !metaKeys.includes(slug))
  if (missing.length > 0) {
    throw new Error(
      `sources.yml slugs missing from website/content/_meta.js: ${missing.join(', ')}. ` +
      'Composed sections render but are unreachable from the sidebar without a _meta entry.'
    )
  }
}

export async function loadSources(file) {
  return normalizeSources(parse(await readFile(file, 'utf8')))
}
