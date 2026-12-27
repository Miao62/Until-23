import { open, opendir, readFile, lstat } from 'node:fs/promises'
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
    // Search results are previewed automatically. Never follow a shortcut
    // or silently open a known credentials file as the first matched row.
    if (/^(?:\.env(?:\..*)?|\.netrc|\.npmrc|\.git-credentials|id_(?:rsa|ecdsa|ed25519|dsa)|auth\.json|credentials(?:\.json)?|client_secret.*\.json|.*\.(?:key|p12|pfx|pem))$/i.test(name) ||
        /(?:^|[\\/])(?:\.ssh|\.aws|\.gnupg)(?:[\\/]|$)/i.test(targetPath))
      return { path: targetPath, name, kind: 'binary', size: 0, modified: 0, error: '此文件可能包含凭据，已停用自动预览' }
    const st = await lstat(targetPath)
    if (!st.isDirectory() && !st.isFile())
      return { path: targetPath, name, kind: 'binary', size: 0, modified: 0, error: '不自动预览链接或特殊文件' }
    const modified = Math.round(st.mtimeMs)
    if (st.isDirectory()) {
      const dir = await opendir(targetPath, { bufferSize: 64 })
      const children: { name: string; isFolder: boolean }[] = []
      let size = 0
      for await (const entry of dir) {
        if (children.length < 24) children.push({ name: entry.name, isFolder: entry.isDirectory() })
        if (++size > 2048) break
      }
      children.sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.name.localeCompare(b.name, 'zh-CN'))
      return { path: targetPath, name, kind: 'folder', size: Math.min(size, 2048), truncated: size > 2048, modified, children }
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
