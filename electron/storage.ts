import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Data } from '../src/shared/model'
import { defaults, emptyData } from '../src/shared/model'
import { validateSettings } from '../src/shared/state'

export class LocalStore {
  readonly file: string
  data: Data
  constructor(directory: string) {
    this.file = join(directory, 'until23.json')
    this.data = emptyData()
    if (!existsSync(this.file)) return
    const raw = readFileSync(this.file, 'utf8')
    try {
      const saved = JSON.parse(raw) as Data
      if (saved.version !== 1 || !saved.days || typeof saved.days !== 'object') throw Error('Invalid data')
      saved.settings = { ...defaults, ...saved.settings }
      saved.reminders ??= {}
      validateSettings(saved.settings)
      for (const day of Object.values(saved.days)) {
        if (!Number.isFinite(day.wake) || !Array.isArray(day.goals)
          || day.goals.some(g => !g || typeof g.text !== 'string')) throw Error('Invalid day')
      }
      this.data = saved
    } catch {
      // Preserve an unreadable file for recovery before a fresh day is written.
      renameSync(this.file, this.file + '.recovery-' + Date.now())
    }
  }
  save(next: Data) {
    writeFileSync(this.file + '.tmp', JSON.stringify(next), { mode: 0o600, flush: true })
    renameSync(this.file + '.tmp', this.file)
    this.data = next
  }
}
