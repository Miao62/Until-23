import { clipboard, nativeImage, ClipboardItem as ElectronClipboardItem } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ClipItem, ClipKind, ClipState } from '../../src/shared/studio'

const MAX_ITEMS = 60
const MAX_IMAGES = 10
const MAX_TEXT_CHARS = 12_000
const POLL_MS = 750

export function classifyClipText(raw: string): ClipKind {
  const s = raw.trim()
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)) return 'color'
  if (/^https?:\/\/\S+$/i.test(s)) return 'link'
  const lines = s.split(/\r?\n/)
  if (
    lines.length >= 2 &&
    /(?:function\s|const\s|let\s|import\s|export\s|class\s|def\s|return\s|=>|\{\s*$|\}\s*$|;\s*$|<\/[a-z]+>)/m.test(s)
  ) {
    return 'code'
  }
  if (/^(?:git|npm|pnpm|yarn|docker|kubectl|python|node|curl|ssh)\s+/i.test(s)) return 'code'
  return 'text'
}

export class ClipboardService {
  state: ClipState = { items: [], note: '', noteAt: 0 }
  private file: string
  private timer?: NodeJS.Timeout
  private saveTimer?: NodeJS.Timeout
  private lastSig = ''
  private recordingGeneration = 0
  private polling = false
  private closed = false

  constructor(dir: string, private changed: () => void) {
    this.file = join(dir, 'clipboard.json')
    this.load()
  }

  private load() {
    if (!existsSync(this.file)) return
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      if (Array.isArray(parsed?.items)) {
        this.state.items = parsed.items.slice(0, MAX_ITEMS)
      }
      if (typeof parsed?.note === 'string') {
        this.state.note = parsed.note
        this.state.noteAt = Number(parsed?.noteAt ?? 0)
      }
    } catch { /* start clean on corrupt file */ }
  }

  private persist(immediate = false) {
    clearTimeout(this.saveTimer)
    const write = () => {
      this.saveTimer = undefined
      try {
        const tmp = this.file + '.tmp'
        writeFileSync(tmp, JSON.stringify(this.state), { flush: true })
        renameSync(tmp, this.file)
      } catch { /* ignore disk hiccup */ }
    }
    if (immediate) write()
    else this.saveTimer = setTimeout(write, 350)
  }

  setRecording(enabled: boolean) {
    if (!enabled) {
      clearInterval(this.timer)
      this.timer = undefined
      this.recordingGeneration++
      return
    }
    if (this.timer || this.closed) return
    void this.capture(true)
    this.timer = setInterval(() => void this.capture(false), POLL_MS)
  }

  private async capture(initial: boolean) {
    if (this.closed || this.polling) return
    const generation = this.recordingGeneration
    this.polling = true
    try {
      // 1. Check plain text via Electron 45 async W3C Clipboard API
      const raw = await clipboard.readText().catch(() => '')
      if (generation !== this.recordingGeneration || this.closed) return
      if (raw && raw.trim()) {
        const text = raw.length > MAX_TEXT_CHARS ? raw.slice(0, MAX_TEXT_CHARS) : raw
        const sig = 't:' + createHash('sha1').update(text).digest('hex')
        if (sig !== this.lastSig) {
          this.lastSig = sig
          if (!(initial && this.state.items[0]?.text === text)) {
            this.pushItem({
              id: randomUUID(),
              kind: classifyClipText(text),
              text,
              pinned: false,
              at: Date.now(),
              chars: raw.length
            })
          }
        }
        return
      }

      // 2. Check images via Electron 45 clipboard.read()
      const hasPng = await clipboard.has('image/png').catch(() => false)
      const hasJpeg = !hasPng && await clipboard.has('image/jpeg').catch(() => false)
      if (hasPng || hasJpeg) {
        const mime = hasPng ? 'image/png' : 'image/jpeg'
        const items = await clipboard.read().catch(() => [])
        for (const entry of items) {
          if (!entry.types.includes(mime)) continue
          const blob = await entry.getType(mime)
          const buf = Buffer.from(await blob.arrayBuffer())
          if (!buf.length) continue
          const img = nativeImage.createFromBuffer(buf)
          if (img.isEmpty()) continue
          const size = img.getSize()
          const thumb = size.width > 420 ? img.resize({ width: 420, quality: 'good' }) : img
          const png = thumb.toPNG()
          if (!png.length || png.length > 260_000) continue
          const sig = 'i:' + createHash('sha1').update(png).digest('hex')
          if (sig === this.lastSig) return
          this.lastSig = sig
          const dataUrl = 'data:image/png;base64,' + png.toString('base64')
          if (initial && this.state.items[0]?.imageDataUrl === dataUrl) return
          if (generation !== this.recordingGeneration || this.closed) return
          this.pushItem({
            id: randomUUID(),
            kind: 'image',
            text: `截图 ${size.width} × ${size.height}`,
            imageDataUrl: dataUrl,
            pinned: false,
            at: Date.now(),
            chars: 0
          })
          return
        }
      }
    } catch { /* clipboard temporarily locked by another app */ } finally {
      this.polling = false
    }
  }

  private pushItem(item: ClipItem) {
    const existingIdx = this.state.items.findIndex(it =>
      item.kind === 'image' ? it.imageDataUrl === item.imageDataUrl : it.kind !== 'image' && it.text === item.text
    )
    let next = [...this.state.items]
    if (existingIdx >= 0) {
      const prev = next[existingIdx]
      next.splice(existingIdx, 1)
      next.unshift({ ...prev, at: item.at })
    } else {
      next.unshift(item)
    }

    let imgCount = 0
    next = next.filter(it => {
      if (it.pinned) return true
      if (it.kind === 'image') {
        imgCount++
        return imgCount <= MAX_IMAGES
      }
      return true
    })

    const pinned = next.filter(it => it.pinned)
    const normal = next.filter(it => !it.pinned).slice(0, Math.max(10, MAX_ITEMS - pinned.length))
    this.state.items = [...pinned, ...normal].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at)
    this.persist()
    this.changed()
  }

  async copyItem(id: string) {
    const item = this.state.items.find(it => it.id === id)
    if (!item) throw Error('记录不存在')
    if (item.kind === 'image' && item.imageDataUrl) {
      const img = nativeImage.createFromDataURL(item.imageDataUrl)
      if (img.isEmpty()) throw Error('图片数据无效')
      const png = img.toPNG()
      this.lastSig = 'i:' + createHash('sha1').update(png).digest('hex')
      const blob = new Blob([new Uint8Array(png)], { type: 'image/png' })
      const Ctor = (ElectronClipboardItem ?? globalThis.ClipboardItem) as unknown as new (items: Record<string, Blob>) => Electron.ClipboardItem
      await clipboard.write([new Ctor({ 'image/png': blob })])
    } else {
      this.lastSig = 't:' + createHash('sha1').update(item.text).digest('hex')
      await clipboard.writeText(item.text)
    }
    item.at = Date.now()
    this.state.items = [...this.state.items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at)
    this.persist()
    this.changed()
  }

  togglePin(id: string) {
    const item = this.state.items.find(it => it.id === id)
    if (!item) return
    item.pinned = !item.pinned
    this.state.items = [...this.state.items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at)
    this.persist()
    this.changed()
  }

  removeItem(id: string) {
    this.state.items = this.state.items.filter(it => it.id !== id)
    this.persist()
    this.changed()
  }

  clearUnpinned() {
    this.state.items = this.state.items.filter(it => it.pinned)
    this.persist()
    this.changed()
  }

  setNote(text: string) {
    if (typeof text !== 'string' || text.length > 20_000) throw Error('暂存箱最多保存 20,000 个字符，原文已保留')
    this.state.note = text
    this.state.noteAt = Date.now()
    this.persist()
    this.changed()
  }

  stop() {
    this.closed = true
    clearInterval(this.timer)
    this.timer = undefined
    if (this.saveTimer) this.persist(true)
  }
}
