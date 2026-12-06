import { useState } from 'react'
import { getCurrencyCode, getCurrencySymbol } from '@/lib/appCurrency'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { limsPrimaryBtnClass, limsRegistryFormClass } from '@/lib/limsThemeUi'
import { cn } from '@/lib/utils'
import { GstRateSelect } from '@/features/masters/gst-rates/GstRateSelect'
import { MeasurementUnitSelect } from '@/features/masters/measurement-units/MeasurementUnitSelect'
import { ItemCategorySelect } from './ItemCategorySelect'
import { MakeSelect } from './MakeSelect'
import {
  ITEM_TYPES,
  formatMoneyInput,
  isProductStockFieldVisible,
  hsnSacProblem,
  isValidNumberOrEmpty,
  sanitizeMoneyInput,
  type ItemType,
  type ProductServiceForm,
} from './types'

/** Official GST portal — Search HSN / SAC codes (pre-login available). */
const HSN_SAC_FINDER_URL = 'https://services.gst.gov.in/services/searchhsnsac'

const fieldCellClass = 'col-span-12 flex min-w-0 flex-col space-y-2 sm:col-span-6 lg:col-span-3'

function CurrencyInrField({
  id,
  label,
  value,
  onChange,
  placeholder = '0.00',
  className,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
}) {
  const [focused, setFocused] = useState(false)
  const displayValue = focused ? value : formatMoneyInput(value || '0')

  return (
    <div className={cn('flex min-w-0 flex-col space-y-2', className)}>
      <div className="flex h-5 items-center">
        <Label htmlFor={id}>{label}</Label>
      </div>
      <div className="flex h-8 min-w-0 overflow-hidden rounded-none border border-stone-500 bg-stone-50 focus-within:border-amber-600 focus-within:bg-white focus-within:ring-2 focus-within:ring-amber-500/20">
        <span
          className="inline-flex shrink-0 items-center border-r border-stone-500 bg-stone-100 px-2 text-sm font-semibold text-stone-700"
          aria-hidden
        >
          {getCurrencySymbol()}
        </span>
        <Input
          id={id}
          type="text"
          inputMode="decimal"
          value={displayValue}
          onFocus={() => setFocused(true)}
          onChange={(e) => onChange(sanitizeMoneyInput(e.target.value))}
          onBlur={() => {
            setFocused(false)
            onChange(formatMoneyInput(value || '0'))
          }}
          placeholder={placeholder}
          className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent text-right tabular-nums shadow-none focus-visible:ring-0"
          aria-label={`${label} in ${getCurrencyCode()}`}
        />
      </div>
    </div>
  )
}

export function ProductsServicesForm({
  form,
  onChange,
  canSave,
  saveLoading,
  onSave,
  onItemTypeChange,
  codeLocked,
  hideFooter = false,
}: {
  form: ProductServiceForm
  onChange: (next: ProductServiceForm) => void
  canSave: boolean
  saveLoading: boolean
  onSave: () => void
  /** When item type changes, parent regenerates item code (P-#### / S-####). */
  onItemTypeChange: (itemType: ItemType) => void
  /** Auto code is read-only on create; editable only if parent allows. */
  codeLocked?: boolean
  /** When embedded in a parent dialog that already has a footer */
  hideFooter?: boolean
}) {
  const showStock = isProductStockFieldVisible(form.itemType)
  const priceError =
    !isValidNumberOrEmpty(form.salePrice) ||
    !isValidNumberOrEmpty(form.purchasePrice) ||
    !isValidNumberOrEmpty(form.gstPercent) ||
    !isValidNumberOrEmpty(form.discount) ||
    (showStock &&
      (!isValidNumberOrEmpty(form.openingStock) || !isValidNumberOrEmpty(form.lowStockAlert)))

  const hsnError = hsnSacProblem(form.itemType, form.hsnCode)

  const set = <K extends keyof ProductServiceForm>(key: K, value: ProductServiceForm[K]) => {
    onChange({ ...form, [key]: value })
  }

  return (
    <div className={cn(limsRegistryFormClass, 'flex min-h-0 flex-1 flex-col')}>
      <div
        className={cn(
          'min-h-0 flex-1',
          hideFooter
            ? 'overflow-visible px-0 py-0'
            : 'overflow-y-auto overflow-x-hidden px-4 py-4 sm:px-6 sm:py-5',
        )}
      >
        {priceError ? (
          <p className="mb-4 border-l-2 border-destructive bg-destructive/5 px-3 py-2 text-sm text-destructive">
            Price, GST, discount and stock values must be valid numbers.
          </p>
        ) : null}
        {hsnError ? (
          <p className="mb-4 border-l-2 border-destructive bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {hsnError}
          </p>
        ) : null}

        <div className="grid grid-cols-12 gap-x-5 gap-y-4">
          <div className={fieldCellClass}>
            <div className="flex h-5 items-center">
              <Label htmlFor="ps-item-type" className="min-w-0 truncate">
                Item (Product / Service) *
              </Label>
            </div>
            <Select value={form.itemType} onValueChange={(v) => onItemTypeChange(v as ItemType)}>
              <SelectTrigger id="ps-item-type" className="w-full min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="z-[10000]">
                {ITEM_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className={fieldCellClass}>
            <div className="flex h-5 items-center">
              <Label htmlFor="ps-item-code">Item Code *</Label>
            </div>
            <Input
              id="ps-item-code"
              value={form.itemCode}
              onChange={(e) => set('itemCode', e.target.value.toUpperCase())}
              placeholder={form.itemType === 'Product' ? 'P-0001' : 'S-0001'}
              readOnly={codeLocked}
              className={cn('min-w-0', codeLocked ? 'bg-stone-100 text-stone-700' : undefined)}
            />
          </div>

          <div className={fieldCellClass}>
            <div className="flex h-5 items-center">
              <Label htmlFor="ps-item-category">Item Category *</Label>
            </div>
            <ItemCategorySelect
              id="ps-item-category"
              showLabel={false}
              value={form.itemCategory}
              onChange={(itemCategory) => set('itemCategory', itemCategory)}
              placeholder="Type or Select Category"
              className="min-w-0"
            />
          </div>

          <div className={fieldCellClass}>
            <div className="flex h-5 items-center">
              <Label htmlFor="ps-hsn">{form.itemType === 'Service' ? 'Item SAC Code' : 'Item HSN Code'}</Label>
            </div>
            <div className="relative min-w-0">
              <Input
                id="ps-hsn"
                value={form.hsnCode}
                onChange={(e) => set('hsnCode', e.target.value.replace(/\s+/g, ''))}
                inputMode="numeric"
                aria-invalid={hsnError ? true : undefined}
                placeholder={form.itemType === 'Service' ? 'SAC Code' : 'HSN Code'}
                className="min-w-0 !pr-9"
              />
              <a
                href={HSN_SAC_FINDER_URL}
                target="_blank"
                rel="noreferrer"
                className="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-amber-800 hover:bg-amber-500/10 hover:text-amber-950"
                aria-label="Open HSN Code Finder on GST Portal"
                title="HSN Code Finder"
              >
                <Search size={15} strokeWidth={2.25} aria-hidden />
              </a>
            </div>
          </div>

          <div className="col-span-12 flex min-w-0 flex-col space-y-2 sm:col-span-6">
            <div className="flex h-5 items-center">
              <Label htmlFor="ps-item-name">Item Name *</Label>
            </div>
            <Input
              id="ps-item-name"
              value={form.itemName}
              onChange={(e) => set('itemName', e.target.value)}
              placeholder="Enter Item Name"
              className="min-w-0"
            />
          </div>

          <div className="col-span-12 flex min-w-0 flex-col space-y-2 sm:col-span-6">
            <div className="flex h-5 items-center">
              <Label htmlFor="ps-desc">Item Description</Label>
            </div>
            <Input
              id="ps-desc"
              value={form.itemDescription}
              onChange={(e) => set('itemDescription', e.target.value)}
              placeholder="Item Description"
              className="min-w-0"
            />
          </div>

          <div className={fieldCellClass}>
            <CurrencyInrField
              id="ps-sale"
              label="Sale Price"
              value={form.salePrice}
              onChange={(v) => set('salePrice', v)}
            />
          </div>
          <div className={fieldCellClass}>
            <CurrencyInrField
              id="ps-purchase"
              label="Purchase Price"
              value={form.purchasePrice}
              onChange={(v) => set('purchasePrice', v)}
            />
          </div>
          <div className={fieldCellClass}>
            <div className="flex h-5 items-center">
              <Label htmlFor="ps-gst">GST %</Label>
            </div>
            <GstRateSelect
              id="ps-gst"
              showLabel={false}
              value={form.gstPercent}
              onChange={(gstPercent) => set('gstPercent', gstPercent)}
              placeholder="18"
              className="min-w-0"
            />
          </div>
          <div className={fieldCellClass}>
            <CurrencyInrField
              id="ps-discount"
              label="Discount"
              value={form.discount}
              onChange={(v) => set('discount', v)}
            />
          </div>

          <div className={fieldCellClass}>
            <div className="flex h-5 items-center">
              <Label htmlFor="ps-make">Make</Label>
            </div>
            <MakeSelect
              id="ps-make"
              showLabel={false}
              value={form.make}
              onChange={(make) => set('make', make)}
              placeholder="Type or Select Make"
              className="min-w-0"
            />
          </div>

          <div className={fieldCellClass}>
            <div className="flex h-5 items-center">
              <Label htmlFor="ps-uom">Unit of Measurement</Label>
            </div>
            <MeasurementUnitSelect
              id="ps-uom"
              showLabel={false}
              value={form.unitOfMeasurement}
              onChange={(unitOfMeasurement) => set('unitOfMeasurement', unitOfMeasurement)}
              placeholder="Select or Add Unit"
              className="min-w-0"
            />
          </div>

          {showStock ? (
            <>
              <div className={fieldCellClass}>
                <div className="flex h-5 items-center">
                  <Label htmlFor="ps-opening-stock">Opening Stock</Label>
                </div>
                <Input
                  id="ps-opening-stock"
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={form.openingStock}
                  onChange={(e) => set('openingStock', e.target.value)}
                  placeholder="0"
                  className="min-w-0"
                />
              </div>
              <div className={fieldCellClass}>
                <div className="flex h-5 items-center">
                  <Label htmlFor="ps-low-stock">Low Stock Alert</Label>
                </div>
                <Input
                  id="ps-low-stock"
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={form.lowStockAlert}
                  onChange={(e) => set('lowStockAlert', e.target.value)}
                  placeholder="0"
                  className="min-w-0"
                />
              </div>
            </>
          ) : null}
        </div>
      </div>

      {!hideFooter ? (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3 sm:px-6">
          <Button
            type="button"
            className={cn(limsPrimaryBtnClass, 'h-9 px-4')}
            onClick={onSave}
            disabled={!canSave || saveLoading || priceError}
          >
            {saveLoading ? 'Saving…' : 'Save & Close'}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
