import { useEffect, useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import {
  type BookDocumentKind,
  type FinanceDocumentTemplate,
} from '@/features/settings/lab-settings/documentTemplateTypes'
import { cn } from '@/lib/utils'
import {
  loadDocumentPrintAssets,
  renderDocumentHtml,
  type DocumentPrintAssets,
} from '../quotation/buildQuotationDocumentHtml'
import { resolveSignatureSignedUrl } from '../quotation/quotationSignatureStorage'
import { designForKind, designsForKind, FINANCE_ACCENT_CHOICES } from './documentDesigns'
import { sampleDocumentFor } from './documentDesignSamples'

/** Width of a design's small picture in the list. */
const THUMB_PX = 132
const PAPER_MM = { A4: [210, 297], A5: [148, 210], Letter: [216, 279], Legal: [216, 356] } as const
const mmToPx = (mm: number) => mm * (96 / 25.4)

const NO_ASSETS: DocumentPrintAssets = {
  headerUrl: null,
  footerUrl: null,
  logoUrl: null,
  bank: { bankName: 'Sample Bank', branchName: 'Main Branch', accountNumber: '1234567890', ifsc: 'SAMP0001234', upi: '' },
  companyName: 'Company Name',
  sealSignPath: null,
}

/** The preview sits on a grey desk, centred, like a sheet of paper. */
function onDesk(html: string): string {
  const desk = `<style>
html, body { width: 100% !important; min-height: 100% !important; background: #d6d3d1 !important; }
body { display: flex !important; justify-content: center !important; align-items: flex-start !important; padding: 16px !important; }
.page { box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25); flex: 0 0 auto; }
</style>`
  return html.replace('</head>', `${desk}</head>`)
}

/**
 * Templates screen of a finance section (owner, 5 Dec 2026): the designs down one side, each as a small picture
 * of itself, and the chosen one drawn large beside them with a sample document. What is chosen here is what the
 * section prints, downloads and mails once it is saved.
 */
export function FinanceDesignPicker({
  documentKind,
  template,
  onChange,
}: {
  documentKind: BookDocumentKind
  template: FinanceDocumentTemplate
  onChange: (patch: Partial<FinanceDocumentTemplate>) => void
}) {
  const [loaded, setLoaded] = useState<{ assets: DocumentPrintAssets; sealUrl: string | null } | null>(null)

  const { headerTemplateName, footerTemplateName } = template
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const assets = await loadDocumentPrintAssets({ headerTemplateName, footerTemplateName } as FinanceDocumentTemplate)
        const sealUrl = await resolveSignatureSignedUrl(assets.sealSignPath)
        if (!cancelled) setLoaded({ assets, sealUrl })
      } catch {
        if (!cancelled) setLoaded({ assets: NO_ASSETS, sealUrl: null })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [headerTemplateName, footerTemplateName])

  const designs = designsForKind(documentKind)
  const chosen = designForKind(documentKind, template.designId)

  const [wMm, hMm] = PAPER_MM[template.paperSize]
  const landscape = template.pageOrientation === 'landscape'
  const pageW = mmToPx(landscape ? hMm : wMm)
  const pageH = mmToPx(landscape ? wMm : hMm)
  const thumbScale = THUMB_PX / pageW

  // Every setting but the design itself: the small pictures are drawn again only when one of these changes, so
  // choosing a design does not make the whole list blink.
  const settingsKey = JSON.stringify({ ...template, designId: '' })
  const pictures = useMemo(() => {
    if (!loaded) return null
    const settings = JSON.parse(settingsKey) as FinanceDocumentTemplate
    return Object.fromEntries(
      designsForKind(documentKind).map((d) => [
        d.id,
        renderDocumentHtml(
          [sampleDocumentFor(documentKind)],
          documentKind,
          { ...settings, designId: d.id },
          loaded.assets,
          [loaded.sealUrl],
        ),
      ]),
    ) as Record<string, string>
  }, [loaded, settingsKey, documentKind])
  const large = useMemo(() => (pictures ? onDesk(pictures[chosen.id]) : null), [pictures, chosen.id])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-3 md:flex-row">
      <aside className="flex max-h-[44dvh] w-full shrink-0 flex-col overflow-hidden border border-stone-400 bg-card md:max-h-none md:w-[330px]">
        <div className="shrink-0 border-b border-stone-300 px-3 py-2">
          <p className="text-sm font-semibold text-foreground">Choose a Design</p>
          <p className="text-[11px] leading-snug text-muted-foreground">
            The chosen design is used for print, PDF and e-mail of this section.
          </p>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-2 content-start gap-2 overflow-y-auto p-2">
          {designs.map((d) => {
            const on = d.id === chosen.id
            return (
              <button
                key={d.id}
                type="button"
                aria-pressed={on}
                aria-label={`${d.name} Design`}
                title={d.description}
                onClick={() => onChange({ designId: d.id })}
                className={cn(
                  'group relative flex flex-col items-stretch gap-1 border p-1.5 text-left transition-colors',
                  on
                    ? 'border-amber-600 bg-amber-100/60 ring-1 ring-amber-600'
                    : 'border-stone-300 bg-card hover:border-stone-500',
                )}
              >
                <span
                  className="relative block overflow-hidden border border-stone-300 bg-white"
                  style={{ width: THUMB_PX, height: Math.round(pageH * thumbScale), maxWidth: '100%' }}
                >
                  {pictures ? (
                    <iframe
                      title={`${d.name} design`}
                      srcDoc={pictures[d.id]}
                      tabIndex={-1}
                      aria-hidden
                      className="pointer-events-none absolute left-0 top-0 origin-top-left border-0 bg-white"
                      style={{ width: pageW, height: pageH, transform: `scale(${thumbScale})` }}
                    />
                  ) : null}
                </span>
                <span className="flex items-center gap-1 text-xs font-semibold text-foreground">
                  {on ? <Check size={13} className="shrink-0 text-amber-700" aria-hidden /> : null}
                  {d.name}
                </span>
                <span data-keep-case className="line-clamp-3 text-[10px] leading-snug text-muted-foreground">
                  {d.description}
                </span>
              </button>
            )
          })}
        </div>

        {chosen.usesAccent ? (
          <div className="shrink-0 border-t border-stone-300 px-3 py-2">
            <p className="mb-1.5 text-[11px] font-semibold text-foreground">Colour</p>
            <div className="flex flex-wrap gap-1.5">
              {FINANCE_ACCENT_CHOICES.map((c) => {
                const on = template.accentColor.toLowerCase() === c.value
                return (
                  <button
                    key={c.value}
                    type="button"
                    aria-pressed={on}
                    aria-label={`${c.name} Colour`}
                    title={c.name}
                    onClick={() => onChange({ accentColor: c.value })}
                    className={cn(
                      'flex h-7 w-7 items-center justify-center rounded-full border-2',
                      on ? 'border-foreground' : 'border-transparent',
                    )}
                  >
                    <span className="block h-5 w-5 rounded-full" style={{ backgroundColor: c.value }} />
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}
      </aside>

      <div className="min-h-0 min-w-0 flex-1 overflow-hidden border border-stone-400 bg-stone-300">
        {large ? (
          <iframe
            title={`${chosen.name} design, sample document`}
            srcDoc={large}
            className="h-full w-full border-0 bg-stone-300"
          />
        ) : (
          <p className="px-4 py-6 text-sm text-stone-700">Preparing Preview…</p>
        )}
      </div>
    </div>
  )
}
