import { useEffect, useState, type ComponentType } from 'react'

// Page exits give us a short head start for local chunks. Store the resolved
// component so its first render is synchronous when the exit finishes. A
// new suspense boundary per tab otherwise shows a fallback even on cache hits.
export function deferredPage<P extends object>(load: () => Promise<ComponentType<P>>) {
  let resolved: ComponentType<P> | undefined
  let pending: Promise<ComponentType<P>> | undefined
  function warm() {
    return pending ??= load().then(page => {
      resolved = page
      return page
    }, error => {
      pending = undefined
      throw error
    })
  }
  function Page(props: P) {
    const [View, setView] = useState(() => resolved)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
      if (View || failed) return
      let current = true
      void warm().then(component => {
        if (current) setView(() => component)
      }, () => { if (current) setFailed(true) })
      return () => { current = false }
    }, [View, failed])
    if (View) return <View {...props}/>
    return <div className="loading" role="status">{failed
      ? <button className="subtle" onClick={() => setFailed(false)}>暂时无法打开，点此重试</button>
      : '正在打开…'}</div>
  }
  return Object.assign(Page, { warm })
}
