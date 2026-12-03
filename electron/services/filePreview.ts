import { open, readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { FilePreview } from '../../src/shared/studio'

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon'
}

const TEXT_EXTS = new Set([
  '.txt', '.md', '.markdown', '.json', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.env', '.log', '.csv',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.cs', '.java', '.go', '.rs', '.cpp', '.cc', '.c', '.h', '.hpp',
  '.html', '.htm', '.css', '.scss', '.less', '.xml', '.sql', '.sh', '.bash', '.ps1', '.bat', '.cmd', '.gitignore',
  '.dockerfile', '.vue', '.svelte', '.php', '.rb', '.swift', '.kt', '.lua', '.r'
])

const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_TEXT_BYTES = 14 * 1024

export async function previewLocalFile(targetPath: string): Promise<FilePreview> {
  const name = basename(targetPath)
  try {
    const st = await stat(targetPath)
    const modified = Math.round(st.mtimeMs)
    if (st.isDirectory()) {
      const entries = await readdir(targetPath, { withFileTypes: true })
      const children = entries
        .slice(0, 24)
        .map(e => ({ name: e.name, isFolder: e.isDirectory() }))
        .sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.name.localeCompare(b.name, 'zh-CN'))
      return { path: targetPath, name, kind: 'folder', size: entries.length, modified, children }
    }

    const ext = extname(name).toLowerCase()
    const mime = IMAGE_MIME[ext]
    if (mime && st.size <= MAX_IMAGE_BYTES) {
      const buf = await readFile(targetPath)
      return {
        path: targetPath,
        name,
        kind: 'image',
        size: st.size,
        modified,
        imageDataUrl: `data:${mime};base64,${buf.toString('base64')}`
      }
    }

    if (TEXT_EXTS.has(ext) || (!ext && st.size <= 64 * 1024)) {
      const fh = await open(targetPath, 'r')
      try {
        const readLen = Math.min(st.size, MAX_TEXT_BYTES)
        const buf = Buffer.alloc(readLen)
        await fh.read(buf, 0, readLen, 0)
        // Bail if binary null byte detected
        if (!buf.includes(0)) {
          return {
            path: targetPath,
            name,
            kind: 'text',
            size: st.size,
            modified,
            text: buf.toString('utf8'),
            truncated: st.size > MAX_TEXT_BYTES
          }
        }
      } finally {
        await fh.close()
      }
    }

    return { path: targetPath, name, kind: 'binary', size: st.size, modified }
  } catch (err) {
    return {
      path: targetPath,
      name,
      kind: 'binary',
      size: 0,
      modified: 0,
      error: err instanceof Error ? err.message : '无法读取文件预览'
    }
  }
}
