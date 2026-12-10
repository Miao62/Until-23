import test from 'node:test'
import assert from 'node:assert/strict'
import {
  aggregateLedger,
  computeQuantileThresholds,
  computeRangeStats,
  computeStreaks,
  emptyDailyBreakdown,
  formatBookEquivalence,
  formatDurationCompact,
  formatModelLabel,
  formatTokens,
  formatTokensInM,
  parseAgyGenMetadata,
  parseAgyStepMetadata,
  parseCodexRolloutJsonl,
  quantileLevel,
  type SessionLedgerEntry
} from '../src/shared/tokenUsage'

// Minimal protobuf wire encoder for test fixtures
function encodeVarint(n: number): number[] {
  const out: number[] = []
  let v = n
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80)
    v = Math.floor(v / 128)
  }
  out.push(v & 0x7f)
  return out
}
function pbVarint(fn: number, val: number): number[] {
  return [...encodeVarint((fn << 3) | 0), ...encodeVarint(val)]
}
function pbBytes(fn: number, bytes: number[] | Uint8Array): number[] {
  const arr = Array.from(bytes)
  return [...encodeVarint((fn << 3) | 2), ...encodeVarint(arr.length), ...arr]
}
function pbStr(fn: number, s: string): number[] {
  return pbBytes(fn, new TextEncoder().encode(s))
}

test('Antigravity gen_metadata 与 step_metadata Protobuf 解码准确提取缓存、思考与耗时', () => {
  const f4 = [
    ...pbVarint(1, 1532),
    ...pbVarint(2, 3657),   // freshInput
    ...pbVarint(3, 214),    // totalOutput
    ...pbVarint(5, 13002),  // cachedInput
    ...pbVarint(9, 74),     // reasoningOutput
    ...pbVarint(10, 140)    // visibleOutput
  ]
  const f12 = [...pbVarint(1, 12), ...pbVarint(2, 500_000_000)] // 12.5s
  const f1 = [...pbBytes(4, f4), ...pbBytes(12, f12), ...pbStr(19, 'gemini-4-neon')]
  const top = new Uint8Array([...pbStr(4, 'req-uuid-1234-5678'), ...pbBytes(1, f1)])

  const parsed = parseAgyGenMetadata(top)
  assert.ok(parsed)
  assert.equal(parsed.requestId, 'req-uuid-1234-5678')
  assert.equal(parsed.model, 'gemini-4-neon')
  assert.equal(parsed.freshInput, 3657)
  assert.equal(parsed.cachedInput, 13002)
  assert.equal(parsed.totalOutput, 214)
  assert.equal(parsed.reasoningOutput, 74)
  assert.equal(parsed.visibleOutput, 140)
  assert.equal(parsed.durationMs, 12500)

  const ts1 = [...pbVarint(1, 1795693633), ...pbVarint(2, 130_000_000)]
  const ts6 = [...pbVarint(1, 1795693638), ...pbVarint(2, 630_000_000)]
  const stepBuf = new Uint8Array([...pbBytes(1, ts1), ...pbBytes(6, ts6), ...pbStr(12, 'req-uuid-1234-5678')])
  const stepMeta = parseAgyStepMetadata(stepBuf)
  assert.equal(stepMeta.requestId, 'req-uuid-1234-5678')
  assert.equal(stepMeta.createdAtMs, 1795693633130)
  assert.equal(stepMeta.completedAtMs - stepMeta.createdAtMs, 5500)
})

test('Codex Rollout JSONL 差分去重解析避免重复计数并正确拆分缓存与推理', () => {
  const lines = [
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.2-astra' } }),
    JSON.stringify({
      timestamp: '2026-12-03T13:10:00.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 10000,
            cached_input_tokens: 8000,
            output_tokens: 500,
            reasoning_output_tokens: 300,
            total_tokens: 10500
          }
        }
      }
    }),
    // Duplicate identical broadcast must be ignored
    JSON.stringify({
      timestamp: '2026-12-03T13:10:01.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 10000,
            cached_input_tokens: 8000,
            output_tokens: 500,
            reasoning_output_tokens: 300,
            total_tokens: 10500
          }
        }
      }
    }),
    JSON.stringify({
      timestamp: '2026-12-03T13:12:00.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 25000,
            cached_input_tokens: 22000,
            output_tokens: 1200,
            reasoning_output_tokens: 700,
            total_tokens: 26200
          }
        }
      }
    })
  ].join('\n')

  const res = parseCodexRolloutJsonl(lines)
  assert.equal(res.model, 'gpt-6.2-astra')
  assert.equal(res.turns, 2)
  assert.equal(res.totalTokens, 26200)
  assert.equal(res.cachedInput, 22000)
  assert.equal(res.freshInput, 3000)
  assert.equal(res.reasoningOutput, 700)
  assert.equal(res.visibleOutput, 500)
})

test('双源日期并集连续天数、部分样本覆盖率与区间刷选聚合准确无误', () => {
  const b1 = emptyDailyBreakdown()
  b1.total = 100_000; b1.cached = 90_000; b1.freshInput = 8_000; b1.reasoning = 1_000; b1.output = 1_000; b1.turns = 4
  b1.models['gemini-4-neon'] = 100_000; b1.hourly[21] = 100_000

  const b2 = emptyDailyBreakdown()
  b2.total = 50_000; b2.unsplit = 50_000; b2.turns = 2
  b2.models['gpt-6.2-astra'] = 50_000; b2.hourly[22] = 50_000

  const entries: SessionLedgerEntry[] = [
    {
      key: 'agy:s1', id: 's1', source: 'agy', model: 'gemini-4-neon', isAutomated: false,
      createdAt: 1, updatedAt: 2, totalTokens: 100_000, cachedInput: 90_000, freshInput: 8_000,
      reasoningOutput: 1_000, visibleOutput: 1_000, unsplitTokens: 0, hasBreakdown: true,
      turns: 4, longestTurnMs: 120_000, daily: { '2026-12-03': b1 }
    },
    {
      key: 'codex:c1', id: 'c1', source: 'codex', model: 'gpt-6.2-astra', isAutomated: true,
      createdAt: 1, updatedAt: 2, totalTokens: 50_000, cachedInput: 0, freshInput: 0,
      reasoningOutput: 0, visibleOutput: 0, unsplitTokens: 50_000, hasBreakdown: false,
      turns: 2, longestTurnMs: 3_032_000, daily: { '2026-12-04': b2 }
    }
  ]

  const now = new Date(2026, 11, 4, 18, 0, 0).getTime()
  const state = aggregateLedger(entries, now)

  // Union of 12-03 (agy) and 12-04 (codex) forms a 2-day streak in "all", while each single source is 1 day
  assert.equal(state.lifetime.all.totalTokens, 150_000)
  assert.equal(state.lifetime.all.activeDays, 2)
  assert.equal(state.lifetime.all.currentStreak, 2)
  assert.equal(state.lifetime.all.longestStreak, 2)
  assert.equal(state.lifetime.all.cacheCoveredSessions, 1)
  assert.equal(state.lifetime.all.totalSessions, 2)
  assert.equal(state.lifetime.all.longestTurnSource, 'codex')
  assert.equal(state.lifetime.agy.currentStreak, 1)
  assert.equal(state.lifetime.codex.currentStreak, 1)

  const rangeAll = computeRangeStats(state.days, 'all', '2026-12-03', '2026-12-04')
  assert.equal(rangeAll.totalTokens, 150_000)
  assert.equal(rangeAll.mainTokens, 100_000)
  assert.equal(rangeAll.autoTokens, 50_000)
  assert.equal(rangeAll.unsplit, 50_000)
  assert.equal(rangeAll.coveredSessions, 1)
  assert.equal(rangeAll.sessions, 2)
  assert.equal(rangeAll.hourly[21], 100_000)
  assert.equal(rangeAll.hourly[22], 50_000)

  const rangeDec4 = computeRangeStats(state.days, 'all', '2026-12-04', '2026-12-04')
  assert.equal(rangeDec4.totalTokens, 50_000)
  assert.equal(rangeDec4.models[0].id, 'gpt-6.2-astra')
})

test('分位数色阶对抗长尾峰值且格式化函数输出精确', () => {
  const th = computeQuantileThresholds([0, 0, 100, 200, 300, 400, 500, 600, 700, 50_000_000])
  assert.equal(quantileLevel(0, th), 0)
  assert.equal(quantileLevel(100, th), 1)
  assert.equal(quantileLevel(50_000_000, th), 4)
  // Median day isn't crushed to lvl 1 by a 50M spike
  assert.ok(quantileLevel(500, th) >= 2)

  assert.deepEqual(computeStreaks(['2026-12-01', '2026-12-02', '2026-12-03'], '2026-12-04'), { current: 3, longest: 3 })
  assert.deepEqual(computeStreaks(['2026-11-20', '2026-11-21'], '2026-12-04'), { current: 0, longest: 2 })

  assert.equal(formatTokens(0), '—')
  assert.equal(formatTokens(331_600_000), '331.6M')
  assert.equal(formatTokens(1_250_000_000), '1250.0M')
  assert.equal(formatTokensInM(0), '—')
  assert.equal(formatTokensInM(500_000), '0.50M')
  assert.equal(formatTokensInM(1_042_300_000), '1042.3M')
  assert.equal(formatDurationCompact(3_032_006), '50分 32秒')
  assert.equal(formatModelLabel('gpt-6.2-astra'), 'GPT-6.2 Astra')
  assert.equal(formatModelLabel('gemini-4-neon'), 'Gemini 4 Neon')
  assert.match(formatBookEquivalence(331_600_000), /5,462 本《伊索寓言》/)
})
