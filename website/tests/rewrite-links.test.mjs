import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeMount, linksIn, rewriteLinks, sitePathFor } from '../scripts/rewrite-links.mjs'

const SLUG = 'kinova-gen3-ros2'

test('a sibling .md link with a fragment becomes the page path plus fragment', () => {
  const out = rewriteLinks('see [interface.md](interface.md#speed-scale).', SLUG, 'guide-goto-ee-pose.md')
  assert.equal(out, 'see [interface.md](/kinova-gen3-ros2/interface/#speed-scale).')
})

test('a .mdx link without a fragment becomes the page path', () => {
  const out = rewriteLinks('[t](troubleshooting.mdx)', SLUG, 'on-robot-runbook.md')
  assert.equal(out, '[t](/kinova-gen3-ros2/troubleshooting/)')
})

test('links resolve relative to the linking file, including ./ and ../', () => {
  assert.equal(sitePathFor(SLUG, 'guides/one.md', './two.md'), '/kinova-gen3-ros2/guides/two/')
  assert.equal(sitePathFor(SLUG, 'guides/one.md', '../interface.md'), '/kinova-gen3-ros2/interface/')
  assert.equal(sitePathFor(SLUG, 'index.mdx', 'guides/one.mdx'), '/kinova-gen3-ros2/guides/one/')
})

test('index pages map to their directory', () => {
  assert.equal(sitePathFor(SLUG, 'guides/one.md', '../index.mdx'), '/kinova-gen3-ros2/')
  assert.equal(sitePathFor(SLUG, 'one.md', 'guides/index.md'), '/kinova-gen3-ros2/guides/')
})

test('a link that climbs out of docs/ is left alone', () => {
  const text = '[readme](../README.md)'
  assert.equal(rewriteLinks(text, SLUG, 'one.md'), text)
})

test('absolute, external, fragment-only and non-page links are left alone', () => {
  const text = [
    '[a](/interfaces/arm)',
    '[b](https://github.com/rammp-org/kinova-gen3-ros2/blob/main/docs/interface.md#x)',
    '[c](#speed-scale)',
    '[d](install.sh)',
    '![e](figures/arm.png)',
    '[f](mailto:someone@example.org)'
  ].join('\n')
  assert.equal(rewriteLinks(text, SLUG, 'one.md'), text)
})

test('a link title is kept', () => {
  const out = rewriteLinks('[t](interface.md "The interface")', SLUG, 'one.md')
  assert.equal(out, '[t](/kinova-gen3-ros2/interface/ "The interface")')
})

test('reference-style definitions are rewritten', () => {
  const out = rewriteLinks('[iface]: interface.md#speed-scale\n', SLUG, 'guides/one.md')
  assert.equal(out, '[iface]: /kinova-gen3-ros2/guides/interface/#speed-scale\n')
})

test('links inside fenced code blocks are left alone', () => {
  const text = 'before [x](a.md)\n\n```md\n[y](b.md)\n```\n\nafter [z](c.md)\n'
  const out = rewriteLinks(text, SLUG, 'one.md')
  assert.equal(out, 'before [x](/kinova-gen3-ros2/a/)\n\n```md\n[y](b.md)\n```\n\nafter [z](/kinova-gen3-ros2/c/)\n')
})

// A folder mount: doc/ of a repo that also has a README, scripts and a plan
// left out of the section.
function folderMount() {
  return describeMount({
    slug: 'ramms',
    repo: 'rammp-org/ramms-sim',
    ref: 'main',
    root: 'doc',
    isFile: false,
    copied: ['index.md', 'getting_started.md', 'guides/linux.md', 'images/hero.webp', 'images/plot.png', '_meta.js'],
    files: [
      'README.md',
      'Scripts/run.py',
      'Scripts/tests/SEGMENTATION.md',
      'doc/index.md',
      'doc/getting_started.md',
      'doc/guides/linux.md',
      'doc/images/hero.webp',
      'doc/images/plot.png',
      'doc/_meta.js',
      'doc/PLAN.md',
      'doc/images/left-out.png'
    ]
  })
}

const linkTo = (target, page = 'getting_started.md', mount = folderMount()) =>
  rewriteLinks(`[x](${target})`, 'ramms', page, mount)

test('mounted: a published page, named with or without its extension, becomes its site path', () => {
  assert.equal(linkTo('index.md'), '[x](/ramms/)')
  assert.equal(linkTo('guides/linux.md#fab-and-bridge'), '[x](/ramms/guides/linux/#fab-and-bridge)')
  assert.equal(linkTo('guides/linux'), '[x](/ramms/guides/linux/)')
  assert.equal(linkTo('../getting_started.md', 'guides/linux.md'), '[x](/ramms/getting_started/)')
  // A folder with no index page is not a page on the site.
  assert.equal(linkTo('guides/'), '[x](https://github.com/rammp-org/ramms-sim/tree/main/doc/guides)')
})

test('mounted: an extension-less sibling link from a page resolves to the sibling page', () => {
  // The kinova-gen3-ros2 case: [Planned moves](guide-goto-actions) in panel.md.
  const mount = describeMount({
    slug: 'kinova-gen3-ros2', repo: 'rammp-org/kinova-gen3-ros2', ref: 'main', root: 'docs', isFile: false,
    copied: ['panel.md', 'guide-goto-actions.md'], files: ['docs/panel.md', 'docs/guide-goto-actions.md']
  })
  assert.equal(
    rewriteLinks('[Planned moves](guide-goto-actions)', 'kinova-gen3-ros2', 'panel.md', mount),
    '[Planned moves](/kinova-gen3-ros2/guide-goto-actions/)'
  )
})

test('mounted: a link leaving the folder becomes a GitHub link', () => {
  assert.equal(linkTo('../README.md#plugins'),
    '[x](https://github.com/rammp-org/ramms-sim/blob/main/README.md#plugins)')
  assert.equal(linkTo('../Scripts/tests/SEGMENTATION.md'),
    '[x](https://github.com/rammp-org/ramms-sim/blob/main/Scripts/tests/SEGMENTATION.md)')
  assert.equal(linkTo('../Scripts'), '[x](https://github.com/rammp-org/ramms-sim/tree/main/Scripts)')
  assert.equal(linkTo('..', 'index.md'), '[x](https://github.com/rammp-org/ramms-sim/tree/main)')
})

test('mounted: a Nextra-style link that works from the page URL is left alone', () => {
  // `../tui` in cli.mdx (served at /sheppy/cli/) means /sheppy/tui/. Resolved
  // from the file it would name the repo's tui/ folder instead.
  const mount = describeMount({
    slug: 'sheppy', repo: 'rammp-org/sheppy', ref: 'main', root: 'docs', isFile: false,
    copied: ['index.mdx', 'cli.mdx', 'tui.mdx'], files: ['docs/index.mdx', 'docs/cli.mdx', 'docs/tui.mdx', 'tui/main.rs']
  })
  for (const [page, text] of [['cli.mdx', '[t](../tui#drift)'], ['index.mdx', '[c](./cli)']]) {
    assert.equal(rewriteLinks(text, 'sheppy', page, mount), text)
  }
})

test('mounted: a page left out of the section becomes a GitHub link', () => {
  assert.equal(linkTo('PLAN.md'), '[x](https://github.com/rammp-org/ramms-sim/blob/main/doc/PLAN.md)')
})

test('mounted: a target that exists nowhere, or outside the repo, is left alone', () => {
  for (const target of ['missing.md', 'guides/missing', '../Nope/x.md', '../../outside.md']) {
    assert.equal(linkTo(target), `[x](${target})`)
  }
})

test('mounted: absolute, external and fragment-only links are left alone', () => {
  const text = '[a](/interfaces/arm) [b](https://example.org/x.md) [c](#prerequisites) [d](mailto:a@example.org)'
  assert.equal(rewriteLinks(text, 'ramms', 'index.md', folderMount()), text)
})

test('mounted: a Markdown image of a published file stays relative, starting with ./, for Nextra to import', () => {
  // Nextra imports `images/plot.png` as written, which the bundler takes for a package.
  const mount = folderMount()
  assert.equal(rewriteLinks('![plot](images/plot.png)', 'ramms', 'index.md', mount), '![plot](./images/plot.png)')
  assert.equal(rewriteLinks('![plot](./images/plot.png)', 'ramms', 'index.md', mount), '![plot](./images/plot.png)')
  assert.equal(rewriteLinks('![plot](../images/plot.png)', 'ramms', 'guides/linux.md', mount), '![plot](../images/plot.png)')
  assert.deepEqual([...mount.linked], [])
})

test('mounted: a Markdown image outside the section comes from raw.githubusercontent.com', () => {
  assert.equal(
    rewriteLinks('![left out](images/left-out.png)', 'ramms', 'index.md', folderMount()),
    '![left out](https://raw.githubusercontent.com/rammp-org/ramms-sim/main/doc/images/left-out.png)'
  )
})

test('mounted: an HTML image of a published file is served from public/<slug>/ and recorded', () => {
  const mount = folderMount()
  const out = rewriteLinks('<p align="center"><img src="images/hero.webp" width="100%" alt="Hero"></p>',
    'ramms', 'index.md', mount)
  assert.equal(out, '<p align="center"><img src="/ramms/images/hero.webp" width="100%" alt="Hero"></p>')
  assert.deepEqual([...mount.linked], ['doc/images/hero.webp'])
})

test('mounted: HTML src and href resolve relative to the page, in either quote style', () => {
  const mount = folderMount()
  const out = rewriteLinks("<a href='../getting_started.md'><img src='../images/plot.png'></a>",
    'ramms', 'guides/linux.md', mount)
  assert.equal(out, "<a href='/ramms/getting_started/'><img src='/ramms/images/plot.png'></a>")
})

test('mounted: a plain link to a published file is served from public/<slug>/', () => {
  const mount = folderMount()
  assert.equal(linkTo('images/plot.png', 'index.md', mount), '[x](/ramms/images/plot.png)')
  assert.deepEqual([...mount.linked], ['doc/images/plot.png'])
})

test('mounted: a badge, an image inside a link, rewrites both', () => {
  const out = rewriteLinks('[![badge](images/left-out.png)](../README.md)', 'ramms', 'index.md', folderMount())
  assert.equal(out,
    '[![badge](https://raw.githubusercontent.com/rammp-org/ramms-sim/main/doc/images/left-out.png)]' +
    '(https://github.com/rammp-org/ramms-sim/blob/main/README.md)')
})

test('mounted: links and tags in inline code and fenced code are left alone', () => {
  const text = 'Write `[x](../README.md)` or `<img src="images/hero.webp">`.\n\n```md\n[y](../README.md)\n```\n'
  assert.equal(rewriteLinks(text, 'ramms', 'index.md', folderMount()), text)
})

test('mounted: text that only looks like a tag is left alone', () => {
  const text = 'Install to ThirdParty/install/<Platform>, or see <https://example.org>.'
  assert.equal(rewriteLinks(text, 'ramms', 'index.md', folderMount()), text)
})

test('mounted: a single-page mount resolves links from the page in the repo', () => {
  const mount = describeMount({
    slug: 'ramms-core', repo: 'rammp-org/ramms-core', ref: 'main', root: 'README.md', isFile: true,
    copied: ['index.md'], files: ['README.md', 'Docs/images/arm.png', 'Source/RammsCore/Public/IK.h']
  })
  const out = rewriteLinks(
    '[self](README.md#ik) [header](Source/RammsCore/Public/IK.h) ![arm](Docs/images/arm.png)',
    'ramms-core', 'index.md', mount)
  assert.equal(out,
    '[self](/ramms-core/#ik) ' +
    '[header](https://github.com/rammp-org/ramms-core/blob/main/Source/RammsCore/Public/IK.h) ' +
    '![arm](https://raw.githubusercontent.com/rammp-org/ramms-core/main/Docs/images/arm.png)')
})

test('mounted: percent-encoded targets are looked up decoded and written encoded', () => {
  const mount = describeMount({
    slug: 's', repo: 'o/r', ref: 'main', root: 'docs', isFile: false,
    copied: ['a.md'], files: ['docs/a.md', 'STEP Files/part.step']
  })
  assert.equal(rewriteLinks('[p](../STEP%20Files/part.step)', 's', 'a.md', mount),
    '[p](https://github.com/o/r/blob/main/STEP%20Files/part.step)')
})

test('describeMount maps pages to site paths and keeps the rest as assets', () => {
  const mount = folderMount()
  assert.equal(mount.pages.get('doc/index.md'), '/ramms/')
  assert.equal(mount.pages.get('doc/guides/linux.md'), '/ramms/guides/linux/')
  assert.ok(mount.assets.has('doc/images/hero.webp'))
  assert.ok(!mount.assets.has('doc/PLAN.md'))
  assert.ok(mount.dirs.has('Scripts/tests'))
})

test('linksIn lists the targets rewriteLinks looks at, with their kind and offset', () => {
  const text = '[a](a.md) ![b](b.png) [![c](c.svg)](d.md)\n`[e](e.md)`\n\n```\n[f](f.md)\n```\n[g]: g.md\n<img src="h.png"> <a href=\'i.md\'>i</a>\n'
  const links = linksIn(text)
  assert.deepEqual(links.map(({ target, kind }) => [target, kind]), [
    ['a.md', 'link'], ['b.png', 'image'], ['c.svg', 'image'], ['d.md', 'link'],
    ['g.md', 'link'], ['h.png', 'source'], ['i.md', 'link']
  ])
  for (const { target, index } of links) assert.equal(text.slice(index, index + target.length), target)
})
