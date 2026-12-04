import { useEffect, useMemo, useRef, useState } from 'react'

/**
 * A mail's own HTML, shown the safe way: inside a sandboxed frame where scripts and forms never run, with a content
 * policy that loads nothing from the internet (no tracking pixels) until the reader asks for the pictures.
 * Pictures that travel inside the mail (data:) always show.
 */
const FRAME_STYLE = `
  html { color-scheme: light; }
  body { margin: 0; padding: 14px 16px 18px; background: #fff; color: #1c1c1e; font: 14px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; overflow-wrap: anywhere; word-break: break-word; }
  img, video { max-width: 100%; height: auto; }
  table { max-width: 100%; }
  pre { white-space: pre-wrap; }
  blockquote { margin: 0 0 0 .8ex; border-left: 2px solid #c7c7cc; padding-left: 1ex; color: #48484a; }
  a { color: #0a66d8; }
`

function frameDocument(html: string, loadRemote: boolean): string {
  const images = loadRemote ? 'data: blob: https: http:' : 'data: blob:'
  const policy = `default-src 'none'; img-src ${images}; media-src 'none'; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'`
  // A mail may bring its own <html>/<head>; only what is inside <body> (and its styles) is kept, so nothing in the
  // mail can come before the policy below.
  const styles = (html.match(/<style[\s\S]*?<\/style>/gi) || []).join('\n')
  const inner = html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html.replace(/<\/?(html|head|body)[^>]*>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '')
  const safe = `${styles}${inner}`.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<meta[^>]*>/gi, '').replace(/<base[^>]*>/gi, '').replace(/<link[^>]*>/gi, '')
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>${FRAME_STYLE}</style></head><body>${safe}</body></html>`
}

export function MailHtmlFrame({
  html,
  loadRemote,
  onMailto,
}: {
  html: string
  loadRemote: boolean
  onMailto: (address: string) => void
}) {
  const ref = useRef<HTMLIFrameElement | null>(null)
  const [height, setHeight] = useState(240)
  const doc = useMemo(() => frameDocument(html, loadRemote), [html, loadRemote])
  const onMailtoRef = useRef(onMailto)
  useEffect(() => {
    onMailtoRef.current = onMailto
  }, [onMailto])

  useEffect(() => {
    const frame = ref.current
    if (!frame) return
    let observer: ResizeObserver | null = null
    const attach = () => {
      const inner = frame.contentDocument
      if (!inner?.body) return
      // The body's own height: the document's would never be less than the frame it sits in.
      const measure = () => setHeight(Math.max(80, Math.ceil(Math.max(inner.body.scrollHeight, inner.body.getBoundingClientRect().height))))
      measure()
      observer?.disconnect()
      observer = new ResizeObserver(measure)
      observer.observe(inner.body)
      // Links open in a new tab; a mail address opens a new message here instead of another mail program.
      inner.addEventListener('click', (event) => {
        const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
        if (!link) return
        const href = link.getAttribute('href') ?? ''
        event.preventDefault()
        if (/^mailto:/i.test(href)) {
          onMailtoRef.current(decodeURIComponent(href.replace(/^mailto:/i, '').split('?')[0]))
          return
        }
        if (/^https?:\/\//i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
      })
    }
    frame.addEventListener('load', attach)
    if (frame.contentDocument?.readyState === 'complete') attach()
    return () => {
      frame.removeEventListener('load', attach)
      observer?.disconnect()
    }
  }, [doc])

  return (
    <iframe
      ref={ref}
      title="Mail Content"
      // No allow-scripts and no allow-forms: nothing in the mail can run or post. Same-origin only lets this page
      // measure the content and handle link clicks.
      sandbox="allow-same-origin"
      srcDoc={doc}
      className="block w-full border-0 bg-white"
      style={{ height }}
    />
  )
}
