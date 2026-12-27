import { usePageVisible } from './useClock'
import { useState, useMemo, useRef, useCallback, useEffect } from 'react'
import { ArrowLeftRight, File, FolderOpen, Laptop, LoaderCircle, Plus, RefreshCw, Smartphone, Square, UploadCloud, Wifi, X } from 'lucide-react'
import { qrPath } from '../shared/qr'
import type { TransferAction, TransferState } from '../shared/transfer'
import './transfer.css'

const size = (n: number) => n < 1024 ? n + ' B' : n < 1048576 ? Math.ceil(n/1024) + ' KB' : (n/1048576).toFixed(1) + ' MB'

export function TransferPage() {
  const [data, setData] = useState<TransferState>()
  const [error, setError] = useState('')
  const [remote, setRemote] = useState(false)
  const [ip, setIp] = useState('')
  const [over, setOver] = useState(false)
  const [action, setAction] = useState<TransferAction | 'drop'>()
  const busy = !!action
  const opening = action === 'renew' || (action === 'start' && remote)
  const [inbox, setInbox] = useState(false)
  const incomingCount = useRef(0)
  const visible = usePageVisible()
  const seq = useRef(0)
  const run = useCallback(async (action: TransferAction | 'drop', value?: string, files?: File[]) => {
    const isPoll = action === 'status'
    const id = isPoll ? seq.current : ++seq.current
    if (!isPoll) { setAction(action); setError('') }
    try {
      const result = action === 'drop' ? await window.until.transferDrop(files || []) : await window.until.transfer(action, value)
      if (id !== seq.current) return
      if (result.error && result.link !== 'offline') setError(result.error)
      if (result.address || result.link) setRemote(result.remote)
      if (result.incoming.length > incomingCount.current) setInbox(true)
      if (action === 'start' || action === 'pick' || action === 'drop') setInbox(false)
      incomingCount.current = result.incoming.length
      setData(result)
    } catch { if (id === seq.current) setError('暂时无法互传，请重新打开此页') }
    finally {
      if (!isPoll && id === seq.current) { ++seq.current; setAction(undefined) }
    }
  }, [])
  const on = !!(data?.address || data?.link)
  const connecting = data?.link === 'connecting'
  const offline = data?.link === 'offline'
  const label = data?.active && data.via === 'pipe' ? '加密中转' + (data.progress === undefined ? ' · 传输中' : ' · ' + data.progress + '%') :
    data?.active && data.via === 'relay' ? '备用线路传输中' :
    data?.direct ? '已直连' : connecting ? '正在连接' : offline ? '连接中断' :
    data?.active ? '传输中' : data?.pairing ? '尝试直连中' :
    data?.online ? (data.remote ? '加密中转' : '手机已连接') : '等待扫码'
  useEffect(() => {
    if (visible) void run('status')
    // Keep in-flight user operations alive in the tray.
  }, [run, visible])
  useEffect(() => {
    if (!visible || (!opening && (!on || busy))) return
    let cancelled = false, id: number
    const poll = async () => {
      if (cancelled || document.hidden) return
      await run('status')
      if (!cancelled) id = window.setTimeout(poll, opening || connecting ? 400 : 1300)
    }
    id = window.setTimeout(poll, opening || connecting ? 400 : 1300)
    return () => { cancelled = true; clearTimeout(id) }
  }, [on, busy, opening, connecting, run, visible])
  const qr = useMemo(() => data?.address ? qrPath(data.address + '/#' + data.key) : '', [data?.address, data?.key])
  const files = (inbox ? data?.incoming : data?.outgoing) || []
  const selected = data?.networks.includes(ip) ? ip : data?.networks[0]
  return <div className="page transfer-page">
    <div className="page-head">
      <div><p className="eyebrow">{remote ? 'REMOTE TRANSFER' : 'LOCAL TRANSFER'}</p><h1>手机互传</h1></div>
      <div className="actions">
        {on && <span className="sys-badge" role="status"><i className={'signal ' + (data?.direct || (data?.online && !offline && !connecting) ? 'ok' : 'amber')} />{label}</span>}
        {(on || opening) && <button className="subtle" disabled={busy && !opening} onClick={() => void run('stop')}><Square size={12}/>{(connecting || opening) && !data?.outgoing.length && !data?.direct ? '取消连接' : '停止互传'}</button>}
      </div>
    </div>
    {error && <div role="alert" className="tx-alert">{error}<button onClick={()=>setError('')} aria-label="关闭提示"><X size={14}/></button></div>}
    {!on || !data ? <div className="tx-intro">
      <div className="tx-modes">
        <button disabled={busy} aria-pressed={!remote} onClick={()=>{setRemote(false);setError('')}}>局域网</button>
        <button disabled={busy} aria-pressed={remote} onClick={()=>{setRemote(true);setError('')}}>跨网 · 测试版</button>
      </div>
      <div className="tx-orbit" aria-hidden="true">
        <Laptop size={52} strokeWidth={1.2}/><ArrowLeftRight size={24} /><Smartphone size={42} strokeWidth={1.35}/>
      </div>
      <h2>在手机和电脑之间传文件</h2>
      {remote ? <p>手机用流量也能扫码，无需安装软件。<br/>优先直连，无法直连时自动中转。文件和文件名均加密，单个最大 20 MB。</p> :
        <p>两台设备连上同一 Wi-Fi，开启后用手机相机扫码。<br/>照片、文档、压缩包都能传，手机无需安装软件。</p>}
      <button className="primary" disabled={busy} onClick={() => void run('start', remote ? 'remote' : selected)}><Wifi size={16}/>{busy ? '正在连接…' : remote ? '开启跨网互传' : '开启互传'}</button>
      {remote && <p>扫码后会自动尝试直连，也可以在手机上点「重试直连」</p>}
      {!remote && !!data?.networks.length && <select aria-label="局域网地址" value={selected} onChange={e=>setIp(e.target.value)}>
        {data.networks.map((addr,i)=><option key={addr} value={addr}>{i===0?'推荐地址':'其他地址'}　{addr}</option>)}
      </select>}
      <button className="tx-folder" onClick={()=>void run('folder')}><FolderOpen size={15}/>打开收件箱</button>
    </div> : <div className="tx-grid">
      <section className="tx-join">
        {connecting || offline ? <div className="tx-reconnect" role="status">
          {connecting ? <LoaderCircle className="tx-spin" size={32}/> : <Wifi size={32}/>}
          <h2>{connecting ? '正在获取二维码' : '暂时无法获取二维码'}</h2>
          <p>{connecting ? '正在申请跨网地址 · 第 ' + (data.attempt || 1) + ' / 3 次' : data.error || '请检查电脑网络，再重新获取'}</p>
          <p>{data.direct ? '已直连的手机仍可传文件' : '已添加的文件会保留'}</p>
          {offline && <button className="primary" disabled={busy || !!data.active} onClick={()=>void run('renew')}><RefreshCw size={14}/>重新获取</button>}
        </div> : <>
        <h2>手机扫码连接</h2><p>{data.remote ? (data.renewed && !data.direct ? '地址已更新，请重新扫码' : '跨网加密 · 可用 Edge 打开') : '同一 Wi-Fi，用系统浏览器打开'}</p>
        <svg role="img" aria-label="手机连接二维码" width="180" height="180" viewBox="0 0 45 45" shapeRendering="crispEdges">
          <rect width="45" height="45" fill="white"/><path fill="#101520" d={qr}/>
        </svg>
        {data.remote ? <><strong>二维码含本次密钥</strong><p>请勿转发或公开截图</p>
          {data.congested && !data.direct && <p>当前线路较忙，正在优先尝试直连</p>}
          {!data.direct && <button className="tx-folder tx-renew" title="更新后需重新扫码，已选文件会保留" disabled={busy || !!data.active} onClick={()=>void run('renew')}><RefreshCw size={13}/>打不开？更换二维码</button>}
        </> : <><p>也可在手机浏览器输入</p>
        <strong>{data.address}</strong>
        <div className="tx-code">连接码 <b>{data.pin.slice(0,3)} {data.pin.slice(3)}</b></div></>}
        </>}
      </section>
      <div className="tx-right">
        <section className={'tx-drop' + (over?' over':'')} onDragOver={e=>{e.preventDefault();setOver(true)}}
          onDragLeave={()=>setOver(false)} onDrop={e=>{e.preventDefault();setOver(false);if (!busy) void run('drop', undefined, Array.from(e.dataTransfer.files))}}>
          <UploadCloud size={32} strokeWidth={1.45}/>
          <h2>{over?'松开鼠标添加文件':'拖放文件到这里'}</h2>
          <p>手机可下载已添加的文件 · 单个 {data.remote ? 20 : 100} MB</p>
          <button className="primary" disabled={busy} onClick={()=>void run('pick')}><Plus size={15}/>选择文件</button>
        </section>
        <section className="tx-items">
          <header>
            <button aria-pressed={!inbox} onClick={()=>setInbox(false)}>发给手机 {data.outgoing.length}</button>
            <button aria-pressed={inbox} onClick={()=>setInbox(true)}>已接收 {data.incoming.length}</button>
            <button className="tx-folder" onClick={()=>void run('folder')} title="打开下载目录中的 Until 23 Community 收件箱"><FolderOpen size={15}/>收件箱</button>
          </header>
          {!files.length && <p className="tx-empty">{inbox?'手机发来的文件会自动保存到收件箱':'还没有添加文件'}</p>}
          {files.map(f=><div key={f.id} className="tx-file">
            <File size={18}/><div><span title={f.name}>{f.name}</span><p>{size(f.size)} · {inbox?'已保存':f.sent?'已发送':'等待下载'}</p></div>
            {!inbox && <button disabled={busy} onClick={()=>void run('remove',f.id)}>撤回</button>}
          </div>)}
        </section>
      </div>
    </div>}
    <footer>
      <p>{remote?'手机页面由 localhost.run 提供，无法直连时可经 ppng.io 转发密文。':'仅在可信网络使用，HTTP 传输未加密。'}关闭窗口或 15 分钟未传文件会停止共享。</p>
      <details><summary>连接帮助与大小限制</summary>
        {remote?'电脑需安装 Windows OpenSSH 客户端，网络需允许连接 localhost.run。使用 Cloudflare STUN 协助直连，双方会交换网络地址。中转方可见连接信息和流量大小，请仅在信任相关服务时使用。手机切换网络后可点「重试直连」。更换二维码不会更换密钥，如需让旧设备退出，请停止并重新开启互传。单个文件最大 20 MB。':'手机与电脑需能互相访问。若系统询问网络权限，只在可信的专用网络允许 Until 23。访客网络可能隔离设备，可改用手机热点。更换网络后请停止互传再重新开启。单个文件最大 100 MB。'}每次开启最多接收 1 GB，收发各限 200 个。接收位置为下载目录中的 Until 23 Community 收件箱。
      </details>
    </footer>
  </div>
}
