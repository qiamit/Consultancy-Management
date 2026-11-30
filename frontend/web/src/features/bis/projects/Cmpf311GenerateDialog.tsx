import { FileText, FolderOpen, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { limsDarkBarGlowStyle, limsDialogClass, limsFieldClass, limsOutlineBtnClass } from '@/lib/limsThemeUi'
import { cn } from '@/lib/utils'
import { cmpf311SitRemark, type Cmpf311GenerateTarget, type Cmpf311SitOptions, type Cmpf311TestingArrangement } from './cmpf311Model'

export type Cmpf311GenerateChoice = Cmpf311GenerateTarget | 'all'

const ARRANGEMENTS: Array<{ value: Cmpf311TestingArrangement; label: string }> = [
  { value: 'in-house', label: 'In-House Laboratory' },
  { value: 'iso-17025', label: 'ISO/IEC 17025 Accredited Laboratory' },
  { value: 'bis-lab', label: 'BIS Recognised Laboratory' },
  { value: 'custom', label: 'Type My Own Remark' },
]

const labelCls = 'flex flex-col gap-1 text-xs font-semibold text-stone-700'

/**
 * Generate window of CMPF-311 Own SIT: the source PDFs, what to generate, and — for the SIT table — the number of
 * samples, the frequency and the testing arrangement that writes the Remarks (owner, 30 Nov 2026).
 */
export function Cmpf311GenerateDialog({
  open,
  onOpenChange,
  target,
  onTargetChange,
  options,
  onOptionsChange,
  pdfNames,
  onChoosePdfs,
  disabled,
  onGenerate,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  target: Cmpf311GenerateChoice
  onTargetChange: (target: Cmpf311GenerateChoice) => void
  options: Cmpf311SitOptions
  onOptionsChange: (options: Cmpf311SitOptions) => void
  pdfNames: string[]
  onChoosePdfs: () => void
  disabled: boolean
  onGenerate: () => void
}) {
  const set = <K extends keyof Cmpf311SitOptions>(key: K, value: Cmpf311SitOptions[K]) => onOptionsChange({ ...options, [key]: value })
  const sit = target === 'all' || target === 'test-table'
  const samplesOk = /^\d+$/.test(options.noOfSample.trim())
  const remarkOk = options.arrangement !== 'custom' || options.customRemark.trim().length > 0
  const ready = pdfNames.length > 0 && (!sit || (samplesOk && remarkOk))
  const preview = remarkOk ? cmpf311SitRemark(options) : ''

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        layer="nested"
        aria-describedby={undefined}
        className={cn(limsDialogClass, 'flex !flex-col gap-0 overflow-hidden p-0', 'max-h-[min(92dvh,760px)] w-[min(36rem,calc(100vw-1.5rem))] bg-white')}
      >
        <div className="relative shrink-0 overflow-hidden bg-gradient-to-br from-stone-800 via-stone-900 to-stone-950 px-4 py-2.5 text-white">
          <div className="pointer-events-none absolute inset-0 opacity-[0.18]" style={limsDarkBarGlowStyle} />
          <div className="absolute bottom-0 left-0 h-[2px] w-full bg-gradient-to-r from-amber-500 via-amber-300 to-transparent" />
          <DialogHeader className="relative pr-10 text-left">
            <DialogTitle className="truncate text-base font-semibold tracking-tight text-white">Generate Own SIT</DialogTitle>
          </DialogHeader>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          <section className="space-y-2 border border-stone-300 bg-white p-3">
            <div className="flex items-center gap-2">
              <p className="flex-1 text-xs font-semibold uppercase tracking-wide text-stone-600">Source PDFs ({pdfNames.length})</p>
              <Button type="button" variant="outline" size="sm" className={cn(limsOutlineBtnClass, 'h-8 gap-1.5')} disabled={disabled} onClick={onChoosePdfs}>
                <FolderOpen className="h-4 w-4" aria-hidden /> Choose PDFs
              </Button>
            </div>
            {pdfNames.length ? (
              pdfNames.map((name) => (
                <p key={name} className="flex items-center gap-2 text-sm text-stone-800">
                  <FileText className="h-4 w-4 shrink-0 text-amber-800" aria-hidden />
                  <span className="min-w-0 flex-1 truncate" title={name}>
                    {name}
                  </span>
                </p>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">No PDF Selected. Choose the Product Manual (and the Standard, if needed).</p>
            )}
          </section>

          <label className={labelCls}>
            Generate
            <select className={cn(limsFieldClass, 'h-9')} value={target} disabled={disabled} onChange={(e) => onTargetChange(e.target.value as Cmpf311GenerateChoice)}>
              <option value="all">All Documents</option>
              <option value="annexure-c">Annexure C</option>
              <option value="test-table">SIT Test Table</option>
              <option value="notes">Notes</option>
            </select>
          </label>

          {sit ? (
            <section className="space-y-3 border border-stone-300 bg-white p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-stone-600">SIT Table</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className={labelCls}>
                  No. of Samples (Every Row)
                  <Input
                    className={cn(limsFieldClass, 'h-9', !samplesOk && 'border-red-500')}
                    inputMode="numeric"
                    value={options.noOfSample}
                    disabled={disabled}
                    onChange={(e) => set('noOfSample', e.target.value.replace(/[^\d]/g, ''))}
                  />
                </label>
                <label className={labelCls}>
                  Frequency (Every Row)
                  <Input
                    className={cn(limsFieldClass, 'h-9')}
                    placeholder="As per Product Manual"
                    value={options.frequency}
                    disabled={disabled}
                    onChange={(e) => set('frequency', e.target.value)}
                  />
                </label>
              </div>
              <label className={labelCls}>
                Where Will the Tests Be Done? (Remarks)
                <select
                  className={cn(limsFieldClass, 'h-9')}
                  value={options.arrangement}
                  disabled={disabled}
                  onChange={(e) => set('arrangement', e.target.value as Cmpf311TestingArrangement)}
                >
                  {ARRANGEMENTS.map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </label>
              {options.arrangement === 'custom' ? (
                <label className={labelCls}>
                  Remark for Every Row
                  <Input className={cn(limsFieldClass, 'h-9')} value={options.customRemark} disabled={disabled} onChange={(e) => set('customRemark', e.target.value)} />
                </label>
              ) : null}
              {preview ? (
                <p className="text-xs text-stone-600">
                  Remarks: <span className="text-stone-900">{preview}</span>
                  {' · '}Test Equipment: <span className="text-stone-900">{options.arrangement === 'in-house' ? 'R' : 'S'}</span>
                </p>
              ) : null}
            </section>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2 border-t border-stone-200 bg-white px-4 py-3">
          <Button type="button" variant="outline" className={cn(limsOutlineBtnClass, 'h-9 flex-1')} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            className="h-9 flex-1 gap-1.5 rounded-none border border-amber-700 bg-amber-700 text-white hover:bg-amber-800"
            disabled={disabled || !ready}
            onClick={onGenerate}
          >
            <Sparkles className="h-4 w-4" aria-hidden /> Generate
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
