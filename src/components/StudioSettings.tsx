import { useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import type { Config } from '../shared/studio'
import type { Dispatch } from './StudioPages'

type Field = [keyof Config, string, string?]
const groups: { title: string; fields: Field[] }[] = [
  {
    title: '本机 AI 客户端',
    fields: [
      ['agy', 'Antigravity CLI', '留空自动发现 agy.exe'],
      ['codex', 'Codex CLI', '留空自动发现 codex.exe'],
      ['interval', '额度刷新间隔（分钟）'],
      ['Neon', 'Gemini 4 Neon'],
      ['Opus', 'Claude Opus 5.5'],
      ['Astra', 'ChatGPT 6.2 Astra']
    ]
  },
  {
    title: 'Everything 全盘搜索',
    fields: [['everything', 'Everything 路径', '留空自动发现 Everything.exe']]
  }
]

function Fields({ title, fields, config, send }: { title: string; fields: Field[]; config: Config; send: Dispatch }) {
  const [patch, setPatch] = useState<Partial<Config>>({})
  return <details className="settings-group">
    <summary>{title}<ChevronDown size={15} /></summary>
    <div>
      {fields.map(([k, label, hint]) => (
        <label key={k}>
          {label}
          <input
            value={String(patch[k] ?? config[k])}
            type={k === 'interval' ? 'number' : 'text'}
            placeholder={hint}
            onChange={e => setPatch({ ...patch, [k]: k === 'interval' ? Number(e.target.value) : e.target.value })}
          />
        </label>
      ))}
      <button className="subtle" disabled={!Object.keys(patch).length} onClick={async () => { if (await send({ type: 'config', patch })) setPatch({}) }}>
        <Check size={13} />保存配置
      </button>
    </div>
  </details>
}

export function StudioSettings({ config, send }: { config: Config; send: Dispatch }) {
  return <>
    {([
      ['aiEnabled', '连接本机 AI 客户端（额度、圆桌和 AI 助手）'],
      ...(config.aiEnabled ? [['shareAiContext', '向 AI 助手提供今日目标与持仓摘要'] as const] : []),
      ['clipboardHistory', '记录本机剪贴板历史'],
      ['everythingEnabled', '使用已安装的 Everything 全盘索引'],
      ['tray', '关闭窗口时留在托盘'],
      ['stayStudio', '工作台内点「今日」保持展开'],
      ['redUp', '市场仪表盘使用红涨绿跌'],
      ['openingAnimations', '启用模块开场动画']
    ] as const).map(([k, text]) => (
      <div className="pref-row" key={k}>
        <span>{text}</span>
        <button
          type="button"
          className={'switch ' + (config[k] ? 'on' : '')}
          role="switch"
          aria-checked={config[k]}
          aria-label={text}
          onClick={() => void send({ type: 'config', patch: { [k]: !config[k] } })}
        >
          <i />
        </button>
      </div>
    ))}
    {groups.filter(g => g.fields[0][0] === 'everything' ? config.everythingEnabled : config.aiEnabled).map(g => <Fields key={g.title} {...g} config={config} send={send} />)}
  </>
}
