export interface CalcResult {
  expression: string
  value: string
  detail: string
}

const UNITS: Record<string, { label: string; toBase: (v: number) => { out: string; detail: string } }> = {
  usd: { label: '美元', toBase: v => ({ out: (v * 7.25).toFixed(2) + ' CNY', detail: `${v} USD ≈ ${(v * 7.25).toFixed(2)} CNY（参考汇率 7.25）` }) },
  cny: { label: '人民币', toBase: v => ({ out: (v / 7.25).toFixed(2) + ' USD', detail: `${v} CNY ≈ ${(v / 7.25).toFixed(2)} USD（参考汇率 7.25）` }) },
  rmb: { label: '人民币', toBase: v => ({ out: (v / 7.25).toFixed(2) + ' USD', detail: `${v} RMB ≈ ${(v / 7.25).toFixed(2)} USD（参考汇率 7.25）` }) },
  hkd: { label: '港币', toBase: v => ({ out: (v * 0.93).toFixed(2) + ' CNY', detail: `${v} HKD ≈ ${(v * 0.93).toFixed(2)} CNY（参考汇率 0.93）` }) },
  jpy: { label: '日元', toBase: v => ({ out: (v * 0.048).toFixed(2) + ' CNY', detail: `${v} JPY ≈ ${(v * 0.048).toFixed(2)} CNY` }) },
  eur: { label: '欧元', toBase: v => ({ out: (v * 7.85).toFixed(2) + ' CNY', detail: `${v} EUR ≈ ${(v * 7.85).toFixed(2)} CNY` }) },
  c: { label: '摄氏度', toBase: v => ({ out: ((v * 9) / 5 + 32).toFixed(1) + ' °F', detail: `${v} °C = ${((v * 9) / 5 + 32).toFixed(1)} °F` }) },
  f: { label: '华氏度', toBase: v => ({ out: (((v - 32) * 5) / 9).toFixed(1) + ' °C', detail: `${v} °F = ${(((v - 32) * 5) / 9).toFixed(1)} °C` }) },
  km: { label: '千米', toBase: v => ({ out: (v * 0.621371).toFixed(2) + ' mi', detail: `${v} km = ${(v * 0.621371).toFixed(2)} 英里` }) },
  mi: { label: '英里', toBase: v => ({ out: (v * 1.60934).toFixed(2) + ' km', detail: `${v} mi = ${(v * 1.60934).toFixed(2)} 千米` }) },
  kg: { label: '千克', toBase: v => ({ out: (v * 2.20462).toFixed(2) + ' lb', detail: `${v} kg = ${(v * 2.20462).toFixed(2)} 磅` }) },
  lb: { label: '磅', toBase: v => ({ out: (v * 0.453592).toFixed(2) + ' kg', detail: `${v} lb = ${(v * 0.453592).toFixed(2)} 千克` }) },
  gb: { label: 'GB', toBase: v => ({ out: (v * 1024).toLocaleString('en-US') + ' MB', detail: `${v} GB = ${(v * 1024).toLocaleString('en-US')} MB` }) },
  mb: { label: 'MB', toBase: v => ({ out: (v / 1024).toFixed(3) + ' GB', detail: `${v} MB = ${(v / 1024).toFixed(3)} GB` }) }
}

type Token = { type: 'num'; val: number } | { type: 'op'; val: string }

function tokenize(input: string): Token[] | null {
  const tokens: Token[] = []
  let i = 0
  while (i < input.length) {
    const ch = input[i]
    if (/\s/.test(ch)) { i++; continue }
    if (/[0-9.]/.test(ch)) {
      let end = i + 1
      while (end < input.length && /[0-9._]/.test(input[end])) end++
      const raw = input.slice(i, end).replaceAll('_', '')
      if ((raw.match(/\./g) ?? []).length > 1 || raw === '.') return null
      const num = Number(raw)
      if (!Number.isFinite(num)) return null
      tokens.push({ type: 'num', val: num })
      i = end
      continue
    }
    if ('+-*/^()%'.includes(ch)) {
      tokens.push({ type: 'op', val: ch })
      i++
      continue
    }
    return null
  }
  return tokens
}

// Safe recursive-descent arithmetic evaluator (zero eval/Function)
export function evaluateMath(raw: string): number | null {
  const s = raw.trim().replaceAll('×', '*').replaceAll('÷', '/').replaceAll('（', '(').replaceAll('）', ')')
  if (!s || !/[+\-*/^%]/.test(s)) return null
  const rawTokens = tokenize(s)
  if (!rawTokens || rawTokens.length < 2) return null
  const tokens: Token[] = rawTokens

  let pos = 0
  const peek = () => tokens[pos]
  const eat = () => tokens[pos++]

  function parseExpr(): number | null {
    let left = parseTerm()
    if (left === null) return null
    while (peek()?.type === 'op' && (peek()!.val === '+' || peek()!.val === '-')) {
      const op = eat()!.val
      const right = parseTerm()
      if (right === null) return null
      left = op === '+' ? left + right : left - right
    }
    return left
  }

  function parseTerm(): number | null {
    let left = parsePow()
    if (left === null) return null
    while (peek()?.type === 'op' && (peek()!.val === '*' || peek()!.val === '/' || peek()!.val === '%')) {
      const op = eat()!.val
      const right = parsePow()
      if (right === null) return null
      if (op === '/') {
        if (right === 0) return null
        left = left / right
      } else if (op === '%') {
        if (right === 0) return null
        left = left % right
      } else {
        left = left * right
      }
    }
    return left
  }

  function parsePow(): number | null {
    const base = parseUnary()
    if (base === null) return null
    if (peek()?.type === 'op' && peek()!.val === '^') {
      eat()
      const exp = parsePow()
      if (exp === null) return null
      return Math.pow(base, exp)
    }
    return base
  }

  function parseUnary(): number | null {
    if (peek()?.type === 'op' && (peek()!.val === '+' || peek()!.val === '-')) {
      const op = eat()!.val
      const val = parseUnary()
      if (val === null) return null
      return op === '-' ? -val : val
    }
    return parsePrimary()
  }

  function parsePrimary(): number | null {
    const tok = peek()
    if (!tok) return null
    if (tok.type === 'num') {
      eat()
      let val = tok.val
      // Trailing percent e.g. 20% -> 0.2
      if (peek()?.type === 'op' && peek()!.val === '%' && (!tokens[pos + 1] || (tokens[pos + 1].type === 'op' && tokens[pos + 1].val !== '('))) {
        eat()
        val = val / 100
      }
      return val
    }
    if (tok.type === 'op' && tok.val === '(') {
      eat()
      const inner = parseExpr()
      if (inner === null || peek()?.type !== 'op' || peek()!.val !== ')') return null
      eat()
      return inner
    }
    return null
  }

  const res = parseExpr()
  if (res === null || pos !== tokens.length || !Number.isFinite(res)) return null
  return res
}

export function evaluateQuickCalc(raw: string): CalcResult | null {
  const s = raw.trim()
  if (!s || s.length > 96) return null

  const unitMatch = /^(-?\d+(?:\.\d+)?)\s*([a-zA-Z]{1,4})$/.exec(s)
  if (unitMatch) {
    const num = Number(unitMatch[1])
    const unit = UNITS[unitMatch[2].toLowerCase()]
    if (unit && Number.isFinite(num)) {
      const conv = unit.toBase(num)
      return { expression: s, value: conv.out, detail: conv.detail }
    }
  }

  const math = evaluateMath(s)
  if (math !== null) {
    const rounded = Math.abs(math - Math.round(math)) < 1e-10
      ? Math.round(math).toLocaleString('en-US')
      : Number(math.toFixed(6)).toLocaleString('en-US', { maximumFractionDigits: 6 })
    return {
      expression: s,
      value: rounded,
      detail: `${s} = ${rounded}（回车复制结果）`
    }
  }
  return null
}
