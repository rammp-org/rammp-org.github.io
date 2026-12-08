import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const PAGE_EXTENSIONS = new Set(['.md', '.mdx'])

export function injectEditUrl(text, editUrl) {
  const line = `editUrl: ${JSON.stringify(editUrl)}`
  if (text.startsWith('---\n')) {
    const end = text.indexOf('\n---', 3)
    if (end !== -1) {
      return `${text.slice(0, end)}\n${line}${text.slice(end)}`
    }
  }
  return `---\n${line}\n---\n\n${text}`
}

// relPath is the page's path inside the mounted folder (source.path, docs by
// default). A source that mounts a single page (isFile) edits that page.
export function editUrlFor(source, relPath, { isFile = false } = {}) {
  const posixPath = relPath.split(path.sep).join('/')
  const repoPath = isFile ? source.path : `${source.path ?? 'docs'}/${posixPath}`
  return `https://github.com/${source.repo}/edit/${source.ref}/${repoPath}`
}

export async function injectEditUrls(dir, source, mount = {}) {
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !PAGE_EXTENSIONS.has(path.extname(entry.name))) continue
    const file = path.join(entry.parentPath, entry.name)
    const relPath = path.relative(dir, file)
    const text = await readFile(file, 'utf8')
    await writeFile(file, injectEditUrl(text, editUrlFor(source, relPath, mount)))
  }
}
