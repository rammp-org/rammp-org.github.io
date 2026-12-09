import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { anchorsOf, checkSourceDocs, createSlugger, formatProblem, headingText, slug } from '../scripts/check-source-docs.mjs'

// A source repo on disk: { 'doc/a.md': '...', ... }. Returns its dir and its
// file list (what git ls-files would give).
function repo(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'check-source-docs-'))
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true })
    writeFileSync(path.join(dir, file), text)
  }
  return { dir, files: Object.keys(files) }
}

const SOURCE = { repo: 'rammp-org/example', slug: 'example', path: 'doc', exclude: [] }

function check(files, source = SOURCE) {
  const { dir, files: listed } = repo(files)
  return checkSourceDocs({ repoDir: dir, source, files: listed }).problems.map(formatProblem)
}

const DOCS = {
  'README.md': '# Example\n\n## Building\n',
  'scripts/run.py': 'print()\n',
  'doc/index.md': '# Example\n\n## Getting started\n\nSee [setup](setup.md#on-linux) and [below](#getting-started).\n',
  'doc/setup.md': '# Setup\n\n## On Linux\n\n## On Windows\n\n![shot](images/shot.png) ![again](./images/shot.png)\n',
  'doc/images/shot.png': 'png'
}

test('slug follows github-slugger', () => {
  assert.equal(slug('Hello World'), 'hello-world')
  assert.equal(slug('Foo & Bar'), 'foo--bar')
  assert.equal(slug('API (v2.1): what\'s new?'), 'api-v21-whats-new')
  assert.equal(slug('snake_case and kebab-case'), 'snake_case-and-kebab-case')
  assert.equal(slug('C++ — the “fast” path'), 'c--the-fast-path')
  assert.equal(slug('Émoji 😄 ok'), 'émoji--ok')
  assert.equal(slug('Tab\there'), 'tabhere')
})

test('a repeated slug gets -1, -2, the way github-slugger counts', () => {
  const next = createSlugger()
  assert.deepEqual(['a', 'a', 'a', 'a-1', 'b'].map(next), ['a', 'a-1', 'a-2', 'a-1-1', 'b'])
  const again = createSlugger()
  assert.deepEqual(['a', 'a-1', 'a'].map(again), ['a', 'a-1', 'a-2'])
})

test('heading text drops Markdown and keeps code verbatim', () => {
  assert.equal(headingText('The `snake_case` *and* _emphasis_ **here**'), 'The snake_case and emphasis here')
  assert.equal(headingText('[Linked](other.md#x) and ![img](a.png) text'), 'Linked and  text')
  assert.equal(headingText('<kbd>Ctrl</kbd> + C &amp; \\_escaped\\_'), 'Ctrl + C & _escaped_')
  assert.equal(headingText('`` a`b ``'), 'a`b')
  assert.equal(headingText('snake_case_name'), 'snake_case_name')
})

test('anchors: an h1 is the title (no id on the site), so a later h2 of the same text is not -1', () => {
  const text = '# Setup\n\n## Setup\n\n## Setup\n'
  assert.deepEqual([...anchorsOf(text)].sort(), ['setup', 'setup-1'])
  assert.deepEqual([...anchorsOf(text, { nextra: false })].sort(), ['setup', 'setup-1', 'setup-2'])
})

test('anchors: custom ids, setext headings, summaries and id attributes', () => {
  const text = [
    '---', 'title: x', '---',
    'Intro', '=====',
    'Second level', '------------',
    '## Named [#custom-id]',
    '<details><summary>More detail</summary>', 'x', '</details>',
    '<a id="raw-anchor"></a>',
    '- a list item', '---'
  ].join('\n')
  const anchors = anchorsOf(text)
  for (const id of ['intro', 'second-level', 'custom-id', 'more-detail', 'raw-anchor']) assert.ok(anchors.has(id), id)
  assert.ok(!anchors.has('named'))
  assert.ok(!anchors.has('a-list-item'))
})

test('anchors: headings in code fences and comments do not count', () => {
  const text = '```md\n## In a fence\n```\n\n~~~~\n```\n## Still fenced\n~~~~\n\n<!--\n## Commented\n-->\n\n## Real\n'
  assert.deepEqual([...anchorsOf(text)], ['real'])
})

test('docs whose links and anchors all resolve pass', () => {
  assert.deepEqual(check(DOCS), [])
})

test('a relative link to a page that does not exist fails, with its line', () => {
  const problems = check({ ...DOCS, 'doc/index.md': '# Example\n\nSee [setup](setpu.md).\n' })
  assert.deepEqual(problems, ['doc/index.md:3: setpu.md: doc/setpu.md is not in the repo'])
})

test('a link to a heading that does not exist fails', () => {
  const problems = check({ ...DOCS, 'doc/index.md': '# Example\n\n## Getting started\n\n[a](setup.md#on-mac) [b](#gettingstarted)\n' })
  assert.deepEqual(problems, [
    'doc/index.md:5: setup.md#on-mac: no heading on doc/setup.md has the id "on-mac"',
    'doc/index.md:5: #gettingstarted: no heading on this page has the id "gettingstarted"'
  ])
})

test('an absolute link to the site fails', () => {
  const problems = check({ ...DOCS, 'doc/index.md': '# Example\n\n[x](https://rammp-org.github.io/example/setup/)\n<a href="https://rammp-org.github.io">site</a>\n' })
  assert.equal(problems.length, 2)
  assert.match(problems[0], /^doc\/index\.md:3: .*absolute URL/)
  assert.match(problems[1], /^doc\/index\.md:4: .*absolute URL/)
})

test('a missing image fails, Markdown or HTML', () => {
  const problems = check({ ...DOCS, 'doc/index.md': '# Example\n\n![a](images/gone.png)\n\n<img src="images/gone.png">\n' })
  assert.deepEqual(problems, [
    'doc/index.md:3: images/gone.png: doc/images/gone.png is not in the repo',
    'doc/index.md:5: images/gone.png: doc/images/gone.png is not in the repo'
  ])
})

test('a link that leaves the repo fails', () => {
  assert.deepEqual(check({ ...DOCS, 'doc/index.md': '# Example\n\n[x](../../elsewhere.md)\n' }), [
    'doc/index.md:3: ../../elsewhere.md: leaves the repo: nothing there to link to'
  ])
})

test('links out of the docs folder become GitHub links; a heading in a Markdown file there is checked as GitHub renders it', () => {
  const ok = '# Example\n\n[readme](../README.md#building) [script](../scripts/run.py) [folder](../scripts/)\n'
  assert.deepEqual(check({ ...DOCS, 'doc/index.md': ok }), [])
  assert.deepEqual(check({ ...DOCS, 'doc/index.md': '# Example\n\n[readme](../README.md#build)\n' }), [
    'doc/index.md:3: ../README.md#build: no heading on README.md has the id "build"'
  ])
})

test('a Markdown file outside the checkout (sparse) is not anchor-checked', () => {
  const { dir, files } = repo(DOCS)
  const result = checkSourceDocs({
    repoDir: dir,
    source: SOURCE,
    files: [...files, 'CONTRIBUTING.md']
  })
  assert.deepEqual(result.problems, [])
  const linked = repo({ ...DOCS, 'doc/index.md': '# Example\n\n[c](../CONTRIBUTING.md#anything)\n' })
  assert.deepEqual(checkSourceDocs({ repoDir: linked.dir, source: SOURCE, files: [...linked.files, 'CONTRIBUTING.md'] }).problems, [])
})

test('extension-less, Nextra-style and site-path links to pages pass, and their anchors are checked', () => {
  const pages = {
    ...DOCS,
    'doc/guides/one.mdx': '# One\n\n## Step\n\n[two](../two#later) [setup](/example/setup/#on-windows) [as written](../setup)\n',
    'doc/two.md': '# Two\n\n## Later\n'
  }
  assert.deepEqual(check(pages), [])
  assert.deepEqual(check({ ...pages, 'doc/guides/one.mdx': '# One\n\n[setup](/example/setup/#nope) [x](/example/nowhere/)\n' }), [
    'doc/guides/one.mdx:3: /example/setup/#nope: no heading on doc/setup.md has the id "nope"',
    'doc/guides/one.mdx:3: /example/nowhere/: /example/nowhere/ is no page of /example/'
  ])
})

test('links in code are examples and are not checked', () => {
  assert.deepEqual(check({ ...DOCS, 'doc/index.md': '# Example\n\n`[x](gone.md)`\n\n```md\n[y](gone.md#z)\n```\n' }), [])
})

test('an excluded page is not published, so a link to it goes to GitHub', () => {
  const files = { ...DOCS, 'doc/notes/plan.md': '# Plan\n\n## Phase one\n', 'doc/index.md': '# Example\n\n[plan](notes/plan.md#phase-one)\n' }
  assert.deepEqual(check(files, { ...SOURCE, exclude: ['notes'] }), [])
})

test('an exclude pattern that matches nothing fails, as compose does', () => {
  assert.deepEqual(check(DOCS, { ...SOURCE, exclude: ['AGENTS.md'] }), [
    'doc: AGENTS.md: sources.yml excludes "AGENTS.md", which matches nothing in doc: compose stops on it'
  ])
})

test('a mounted folder that is gone fails', () => {
  assert.deepEqual(check({ 'README.md': '# x\n' }), ["doc: doc does not exist: the site mounts rammp-org/example's doc"])
})

test('a single-page mount checks the page from where it is in the repo', () => {
  const files = { 'README.md': '# Example\n\n## Usage\n\n[use](#usage) [docs](doc/setup.md) [gone](doc/gone.md)\n', 'doc/setup.md': '# Setup\n' }
  assert.deepEqual(check(files, { ...SOURCE, path: 'README.md' }), [
    'README.md:5: doc/gone.md: doc/gone.md is not in the repo'
  ])
})
