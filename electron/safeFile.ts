import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'

// Only for the local journal and display preferences. Account files and
// project directories are deliberately outside this helper's scope.
export class LocalDocument {
  private raw?: string
  private initial = false
  private damaged = false
  private readOnly = false
  warning = ''

  constructor(readonly path: string) {}

  read<T>(decode: (value: unknown) => T): T | undefined {
    for (const file of [this.path, this.path + '.bak', this.path + '.pre-v6.bak']) {
      if (!existsSync(file)) continue
      let raw: string
      try { raw = readFileSync(file, 'utf8') }
      catch {
        if (file === this.path) this.damaged = this.readOnly = true
        continue
      }
      try {
        const data = decode(JSON.parse(raw))
        this.raw = raw
        this.initial = file === this.path
        if (!this.initial) this.warning = this.readOnly ? '原文件暂不可读，已使用只读备份。' : '本地文件异常，已读取上次备份。'
        return data
      } catch {
        if (file === this.path) this.damaged = true
      }
    }
    if (this.damaged) {
      this.readOnly = true
      this.warning = '本地文件无法读取，已保留原件，暂时只读。'
    }
    return undefined
  }

  private atomic(file: string, value: string, verify: boolean) {
    const tmp = file + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(tmp, value, { mode: 0o600, flag: 'wx', flush: true })
      if (verify && readFileSync(tmp, 'utf8') !== value) throw Error('本地备份校验失败')
      renameSync(tmp, file)
    } catch (error) {
      try { unlinkSync(tmp) } catch { /* a failed create has no temp file */ }
      throw error
    }
  }

  write(data: unknown) {
    if (this.readOnly) throw Error(this.warning)
    const next = JSON.stringify(data)
    if (next === this.raw && !this.damaged && existsSync(this.path)) return
    // One pristine copy before the first change plus one rolling fallback.
    // A missing/corrupt primary never replaces the known-good fallback.
    if (this.initial && this.raw && !existsSync(this.path + '.pre-v6.bak'))
      this.atomic(this.path + '.pre-v6.bak', this.raw, true)
    if (this.damaged && existsSync(this.path)) {
      this.atomic(this.path + '.recovery-' + Date.now(), readFileSync(this.path, 'utf8'), true)
    }
    if (this.raw) this.atomic(this.path + '.bak', this.raw, false)
    this.atomic(this.path, next, false)
    this.damaged = false
    this.raw = next
    this.initial = false
    this.warning = ''
  }
}
