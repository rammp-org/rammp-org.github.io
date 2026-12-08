import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  siblingRepoDir, localEnvName, localRepoDir, mountOf, copyDocs, copyPage, copyLinkedFiles,
  sparsePatterns, repoFiles, assertSlugsDontCollideWithHubPages
} from '../scripts/compose.mjs'

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'compose-'))
  const docs = path.join(root, 'repo', 'docs')
  await mkdir(path.join(docs, 'superpowers', 'specs'), { recursive: true })
  await mkdir(path.join(docs, 'guides'), { recursive: true })
  await writeFile(path.join(docs, 'index.mdx'), '# Index\n')
  await writeFile(path.join(docs, 'guides', 'one.mdx'), '# One\n')
  await writeFile(path.join(docs, 'superpowers', 'specs', 'a.md'), '# Spec\n')
  return { root, docs, target: path.join(root, 'out') }
}

test('copyDocs copies the tree and skips excluded directories', async () => {
  const { docs, target } = await fixture()
  await copyDocs(docs, target, ['superpowers'])
  assert.deepEqual((await readdir(target)).sort(), ['guides', 'index.mdx'])
  assert.equal(await readFile(path.join(target, 'guides', 'one.mdx'), 'utf8'), '# One\n')
})

test('copyDocs clears content removed from the source', async () => {
  const { docs, target } = await fixture()
  await mkdir(target, { recursive: true })
  await writeFile(path.join(target, 'stale.mdx'), '# Stale\n')
  await copyDocs(docs, target, ['superpowers'])
  assert.ok(!(await readdir(target)).includes('stale.mdx'))
})

async function excludeFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'compose-exclude-'))
  const docs = path.join(root, 'repo', 'docs')
  await mkdir(path.join(docs, 'Superpowers'), { recursive: true })
  await mkdir(path.join(docs, 'guides', 'superpowers'), { recursive: true })
  await writeFile(path.join(docs, 'index.mdx'), '# Index\n')
  await writeFile(path.join(docs, 'Superpowers', 'x.md'), '# X\n')
  await writeFile(path.join(docs, 'guides', 'AGENTS.md'), '# Agents\n')
  await writeFile(path.join(docs, 'guides', 'superpowers', 'secret.md'), '# Secret\n')
  return { root, docs, target: path.join(root, 'out') }
}

test('copyDocs excludes a nested file matched by its full relative path', async () => {
  const { docs, target } = await excludeFixture()
  await copyDocs(docs, target, ['guides/AGENTS.md'])
  const guidesFiles = await readdir(path.join(target, 'guides'), { recursive: true })
  assert.ok(!guidesFiles.includes('AGENTS.md'))
})

test('copyDocs excludes a nested directory matched by its full relative path', async () => {
  const { docs, target } = await excludeFixture()
  await copyDocs(docs, target, ['guides/superpowers'])
  const guidesFiles = await readdir(path.join(target, 'guides'), { recursive: true })
  assert.ok(!guidesFiles.some(f => f.includes('secret.md')))
})

test('copyDocs matches exclude patterns case-insensitively', async () => {
  const { docs, target } = await excludeFixture()
  await copyDocs(docs, target, ['superpowers'])
  assert.ok(!(await readdir(target)).includes('Superpowers'))
})

test('copyDocs throws when a declared exclude pattern matches nothing', async () => {
  const { docs, target } = await excludeFixture()
  await assert.rejects(
    () => copyDocs(docs, target, ['does-not-exist']),
    /does-not-exist/
  )
})

test('assertSlugsDontCollideWithHubPages throws when a slug names an existing hub .mdx page', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compose-collide-'))
  const contentDir = path.join(root, 'content')
  await mkdir(contentDir, { recursive: true })
  await writeFile(path.join(contentDir, 'platform.mdx'), '# Platform\n')
  assert.throws(
    () => assertSlugsDontCollideWithHubPages([{ slug: 'platform' }], contentDir),
    /platform/
  )
})

test('assertSlugsDontCollideWithHubPages does not throw for a slug with no hub page', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compose-collide-'))
  const contentDir = path.join(root, 'content')
  await mkdir(contentDir, { recursive: true })
  await writeFile(path.join(contentDir, 'platform.mdx'), '# Platform\n')
  assert.doesNotThrow(() => assertSlugsDontCollideWithHubPages([{ slug: 'sheppy' }], contentDir))
})

test('siblingRepoDir finds a checkout beside the hub, or returns null', async () => {
  const { root } = await fixture()
  const hub = path.join(root, 'hub')
  await mkdir(hub, { recursive: true })
  const source = { repo: 'rammp-org/repo' }
  assert.equal(siblingRepoDir(hub, source), path.join(root, 'repo'))
  assert.equal(siblingRepoDir(hub, { repo: 'rammp-org/absent' }), null)
})

test('siblingRepoDir looks for the path a source mounts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compose-sibling-'))
  await mkdir(path.join(root, 'ramms-sim', 'doc'), { recursive: true })
  const hub = path.join(root, 'hub')
  await mkdir(hub, { recursive: true })
  assert.equal(siblingRepoDir(hub, { repo: 'rammp-org/ramms-sim', path: 'doc' }), path.join(root, 'ramms-sim'))
  assert.equal(siblingRepoDir(hub, { repo: 'rammp-org/ramms-sim', path: 'docs' }), null)
})

test('localRepoDir reads DOCS_LOCAL_<SLUG>, and fails when the path is not there', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compose-local-'))
  await mkdir(path.join(root, 'ramms', 'doc'), { recursive: true })
  const source = { slug: 'ramms', repo: 'rammp-org/ramms-sim', path: 'doc' }
  assert.equal(localEnvName({ slug: 'kinova-gen3-ros2' }), 'DOCS_LOCAL_KINOVA_GEN3_ROS2')
  assert.equal(localRepoDir(source, {}), null)
  assert.equal(localRepoDir(source, { DOCS_LOCAL_RAMMS: path.join(root, 'ramms') }), path.join(root, 'ramms'))
  assert.throws(() => localRepoDir(source, { DOCS_LOCAL_RAMMS: root }), /DOCS_LOCAL_RAMMS/)
})

test('mountOf tells a folder from a page, and rejects what cannot be mounted', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compose-mount-'))
  await mkdir(path.join(root, 'doc'), { recursive: true })
  await writeFile(path.join(root, 'README.md'), '# Core\n')
  await writeFile(path.join(root, 'notes.txt'), 'x\n')
  const source = over => ({ repo: 'o/r', ref: 'main', exclude: [], excludeIsDefault: true, ...over })

  assert.equal((await mountOf(root, source({ path: 'doc' }))).isFile, false)
  assert.equal((await mountOf(root, source({ path: 'README.md' }))).isFile, true)
  await assert.rejects(() => mountOf(root, source({ path: 'docs' })), /has no docs at ref main/)
  await assert.rejects(() => mountOf(root, source({ path: 'notes.txt' })), /not a \.md or \.mdx page/)
  await assert.rejects(
    () => mountOf(root, source({ path: 'README.md', exclude: ['x'], excludeIsDefault: false })),
    /exclude applies to a folder/
  )
})

test('copyPage makes a single page the section index, clearing the old section', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compose-page-'))
  await writeFile(path.join(root, 'README.md'), '# Core\n')
  const target = path.join(root, 'out')
  await mkdir(target, { recursive: true })
  await writeFile(path.join(target, 'stale.md'), '# Stale\n')
  await copyPage(path.join(root, 'README.md'), target)
  assert.deepEqual(await readdir(target), ['index.md'])
  assert.equal(await readFile(path.join(target, 'index.md'), 'utf8'), '# Core\n')
})

test('sparsePatterns check out the mounted path and the assets only', () => {
  assert.deepEqual(sparsePatterns({ path: 'doc', assets: [] }), ['/doc'])
  assert.deepEqual(sparsePatterns({ path: 'docs', assets: ['install.sh'] }), ['/docs', '/install.sh'])
})

test('copyLinkedFiles serves the recorded files from public/<slug>/ at their section paths', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compose-linked-'))
  const section = path.join(root, 'content', 'ramms')
  await mkdir(path.join(section, 'images'), { recursive: true })
  await writeFile(path.join(section, 'images', 'hero.webp'), 'webp')
  const publicDir = path.join(root, 'public')
  const mount = { slug: 'ramms', root: 'doc', linked: new Set(['doc/images/hero.webp']) }
  await copyLinkedFiles(section, mount, publicDir)
  assert.equal(await readFile(path.join(publicDir, 'ramms', 'images', 'hero.webp'), 'utf8'), 'webp')
})

test('repoFiles lists tracked and new files, and nothing outside a git checkout', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compose-files-'))
  assert.deepEqual(repoFiles(root), [])
  execFileSync('git', ['init', '-q', root])
  await mkdir(path.join(root, 'doc'), { recursive: true })
  await writeFile(path.join(root, 'README.md'), '# R\n')
  await writeFile(path.join(root, 'doc', 'a.md'), '# A\n')
  execFileSync('git', ['-C', root, 'add', 'README.md'])
  assert.deepEqual(repoFiles(root).sort(), ['README.md', 'doc/a.md'])
})
