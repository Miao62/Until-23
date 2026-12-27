import { LocalDocument } from './safeFile'
import { join } from 'node:path'
import type { Data } from '../src/shared/model'
import { defaults, emptyData } from '../src/shared/model'
import { validateSettings } from '../src/shared/state'

export class LocalStore {
  readonly file: string
  data: Data
  private readonly document: LocalDocument
  get warning() { return this.document.warning }
  constructor(directory: string) {
    this.file = join(directory, 'until23.json')
    this.document = new LocalDocument(this.file)
    this.data = this.document.read(value => {
      const saved = value as Data
      if (saved?.version !== 1 || !saved.days || typeof saved.days !== 'object' || Array.isArray(saved.days)) throw Error('Invalid data')
      saved.settings = { ...defaults, ...saved.settings }
      saved.reminders ??= {}
      validateSettings(saved.settings)
      if (typeof saved.reminders !== 'object' || Array.isArray(saved.reminders) ||
          Object.values(saved.reminders).some(a => !Array.isArray(a) || a.some(s => typeof s !== 'string'))) throw Error('Invalid reminders')
      for (const day of Object.values(saved.days)) {
        if (!Number.isFinite(day.wake) || !Array.isArray(day.goals)
          || (day.sessions != null && (!Array.isArray(day.sessions) ||
             day.sessions.some(s => !s || !Number.isFinite(s.start) || !Number.isFinite(s.end) || !Number.isFinite(s.minutes))))
          || day.goals.some(g => !g || typeof g.text !== 'string')) throw Error('Invalid day')
      }
      return saved
    }) ?? emptyData()
  }
  save(next: Data) {
    this.document.write(next)
    this.data = next
  }
}
