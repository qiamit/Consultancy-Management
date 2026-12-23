import { useEffect, type ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { RequireAuth } from '@/components/auth/RequireAuth'
import { RequireLaboratoryDirector } from '@/components/auth/RequireLaboratoryDirector'
import { useAuth } from '@/hooks/useAuth'
import { lazyPage, warmUpPages } from '@/lib/lazyPage'

// Every page is its own download: opening the app must not wait for the code of all the others.
const GlobalLayout = lazyPage(() => import('@/components/layout/GlobalLayout'))
const DashboardPage = lazyPage(() => import('@/features/dashboard/DashboardPage'))
const LabSettingsPage = lazyPage(() => import('@/features/settings/LabSettingsPage'))
const UserManagementPage = lazyPage(() => import('@/features/settings/UserManagementPage'))
const ModuleAccessPage = lazyPage(() => import('@/features/settings/ModuleAccessPage'))
const AiSettingsPage = lazyPage(() => import('@/features/settings/AiSettingsPage'))
const EmailLogPage = lazyPage(() => import('@/features/settings/email-log/EmailLogPage'))
const ChangeHistoryPage = lazyPage(() => import('@/features/settings/change-history/ChangeHistoryPage'))
const StandardsLibraryPage = lazyPage(() => import('@/features/settings/standards-library/StandardsLibraryPage'))
const ApiKeysPage = lazyPage(() => import('@/features/settings/api-keys/ApiKeysPage'))
const HelpPage = lazyPage(() => import('@/features/help/HelpPage'))
const ContactUsPage = lazyPage(() => import('@/features/contact/ContactUsPage'))
const ClientsPage = lazyPage(() => import('@/features/masters/ClientsPage'))
const IsCodesPage = lazyPage(() => import('@/features/masters/IsCodesPage'))
const ProductServicesPage = lazyPage(() => import('@/features/masters/ProductServicesPage'))
const LaboratoriesMasterPage = lazyPage(() => import('@/features/masters/laboratories/LaboratoriesMasterPage'))
const BisBranchOfficesMasterPage = lazyPage(() => import('@/features/masters/bis-branch-offices/BisBranchOfficesMasterPage'))
const QuotationPage = lazyPage(() => import('@/features/finance/sale/quotation/QuotationPage'))
const ProformaInvoicePage = lazyPage(() => import('@/features/finance/sale/proforma-invoice/ProformaInvoicePage'))
const InvoicePage = lazyPage(() => import('@/features/finance/sale/invoice/InvoicePage'))
const CreditNotePage = lazyPage(() => import('@/features/finance/sale/credit-note/CreditNotePage'))
const PaymentReceiptPage = lazyPage(() => import('@/features/finance/sale/payment-receipt/PaymentReceiptPage'))
const PurchaseBillPage = lazyPage(() => import('@/features/finance/purchase/bill/PurchaseBillPage'))
const PaymentMadePage = lazyPage(() => import('@/features/finance/purchase/payment/PaymentMadePage'))
const DebitNotePage = lazyPage(() => import('@/features/finance/purchase/debit-note/DebitNotePage'))
const PurchaseOrderPage = lazyPage(() => import('@/features/finance/purchase/order/PurchaseOrderPage'))
const RefundPage = lazyPage(() => import('@/features/finance/sale/refund/RefundPage'))
const SalesDebitNotePage = lazyPage(() => import('@/features/finance/sale/debit-note/SalesDebitNotePage'))
const ExpensePage = lazyPage(() => import('@/features/finance/expense/ExpensePage'))
const LedgerPage = lazyPage(() => import('@/features/finance/ledger/LedgerPage'))
const InventoryPage = lazyPage(() => import('@/features/finance/inventory/InventoryPage'))
const AccountsPage = lazyPage(() => import('@/features/finance/accounts/AccountsPage'))
const JournalPage = lazyPage(() => import('@/features/finance/journal/JournalPage'))
const StatementsPage = lazyPage(() => import('@/features/finance/statements/StatementsPage'))
const ReportsPage = lazyPage(() => import('@/features/finance/reports/ReportsPage'))
const BisProjectsMasterPage = lazyPage(() => import('@/features/bis/projects/BisProjectsMasterPage'))
const BisLicenseLifecyclePage = lazyPage(() => import('@/features/bis/renewals/BisLicenseLifecyclePage'))
const BisSurveillanceMasterPage = lazyPage(() => import('@/features/bis/surveillance/BisSurveillanceMasterPage'))
const DailyWorkPage = lazyPage(() => import('@/features/bis/daily-work/DailyWorkPage'))
const StopMarkingMasterPage = lazyPage(() => import('@/features/bis/stop-marking/StopMarkingMasterPage'))
const BisKnowledgeSearchPage = lazyPage(() => import('@/features/bis/knowledge-search/BisKnowledgeSearchPage'))
const EmailToolsPage = lazyPage(() => import('@/features/tools/email/EmailToolsPage'))
const MailPage = lazyPage(() => import('@/features/mail/MailPage'))
const CmsToolsPage = lazyPage(() => import('@/features/tools/cms/CmsToolsPage'))
const ClaudeConnectorPage = lazyPage(() => import('@/features/tools/mcp/ClaudeConnectorPage'))

const PortalLayout = lazyPage(() => import('@/features/portal/PortalLayout'), 'portal')
export const PortalDashboardPage = lazyPage(() => import('@/features/portal/PortalDashboardPage'), 'portal')
export const PortalLicencesPage = lazyPage(() => import('@/features/portal/PortalLicencesPage'), 'portal')
export const PortalLicenceDetailPage = lazyPage(() => import('@/features/portal/PortalLicenceDetailPage'), 'portal')
export const PortalRecordsPage = lazyPage(() => import('@/features/portal/PortalRecordsPage'), 'portal')

/** Stable route shells — avoid remount when App re-renders after auth/session updates. */
export function AuthenticatedShell() {
  return (
    <RequireAuth>
      <StaffArea>
        <GlobalLayout />
      </StaffArea>
    </RequireAuth>
  )
}

/** The staff app: Customer Portal logins go to their own area (the database gives them nothing here anyway). */
function StaffArea({ children }: { children: ReactNode }) {
  const { role, profileReady } = useAuth()
  const ready = profileReady && role !== 'customer'
  useEffect(() => {
    if (ready) warmUpPages('staff')
  }, [ready])
  if (!profileReady) return null
  if (role === 'customer') return <Navigate to="/portal" replace />
  return <>{children}</>
}

/** Customer Portal: only customer logins; staff are sent to the app. */
export function PortalShell() {
  return (
    <RequireAuth>
      <CustomerArea>
        <PortalLayout />
      </CustomerArea>
    </RequireAuth>
  )
}

function CustomerArea({ children }: { children: ReactNode }) {
  const { role, profileReady } = useAuth()
  const ready = profileReady && role === 'customer'
  useEffect(() => {
    if (ready) warmUpPages('portal')
  }, [ready])
  if (!profileReady) return null
  if (role !== 'customer') return <Navigate to="/" replace />
  return <>{children}</>
}

export function LabSettingsRoute() {
  return (
    <RequireLaboratoryDirector>
      <LabSettingsPage />
    </RequireLaboratoryDirector>
  )
}

export function UserManagementRoute() {
  return (
    <RequireLaboratoryDirector>
      <UserManagementPage />
    </RequireLaboratoryDirector>
  )
}

export function ModuleAccessRoute() {
  return (
    <RequireLaboratoryDirector>
      <ModuleAccessPage />
    </RequireLaboratoryDirector>
  )
}

export function AiSettingsRoute() {
  return (
    <RequireLaboratoryDirector>
      <AiSettingsPage />
    </RequireLaboratoryDirector>
  )
}

export { DashboardPage, ClientsPage, IsCodesPage, ProductServicesPage }
export { HelpPage as HelpRoute, ContactUsPage as ContactUsRoute }
export {
  QuotationPage as SaleQuotationRoute,
  ProformaInvoicePage as SaleProformaInvoiceRoute,
  InvoicePage as SaleInvoiceRoute,
  CreditNotePage as SaleCreditNoteRoute,
  PaymentReceiptPage as SalePaymentReceiptRoute,
  PurchaseBillPage as PurchaseBillRoute,
  PaymentMadePage as PaymentMadeRoute,
  DebitNotePage as DebitNoteRoute,
  PurchaseOrderPage as PurchaseOrderRoute,
  RefundPage as RefundRoute,
  SalesDebitNotePage as SalesDebitNoteRoute,
  ExpensePage as ExpenseRoute,
  LedgerPage as LedgerRoute,
  InventoryPage as InventoryRoute,
  AccountsPage as AccountsRoute,
  JournalPage as JournalRoute,
  StatementsPage as StatementsRoute,
  ReportsPage as ReportsRoute,
}

export function BisDailyWorkRoute() {
  return <DailyWorkPage />
}

export function BisNewApplicationsRoute() {
  return <BisProjectsMasterPage key="applications" listMode="applications" />
}

export function BisNewInclusionRoute() {
  return <BisProjectsMasterPage key="inclusion" listMode="inclusion" />
}

export function BisLicenseRenewalsRoute() {
  return <BisLicenseLifecyclePage />
}

export function LicenseStopMarkingRoute() {
  return <StopMarkingMasterPage />
}

export function BisSurveillanceRoute() {
  return <BisSurveillanceMasterPage />
}

export function BisSampleFailureReplyRoute() {
  // Sample failure replies are now cases in License Non-Conformity.
  return <Navigate to="/bis/stop-marking" replace />
}

export function OurBisLicensesRoute() {
  // QE-managed licences are the "Managed by QE" filter of All BIS Licenses.
  return <Navigate to="/bis/projects" replace />
}

export function BisProjectsRoute() {
  return <BisProjectsMasterPage key="all" listMode="all" />
}

export function ExpiredLicensesRoute() {
  return <BisProjectsMasterPage key="expired" listMode="expired" />
}

export function DueSoonLicensesRoute() {
  return <Navigate to="/bis/license-renewals" replace />
}

export function BisKnowledgeSearchRoute() {
  return <BisKnowledgeSearchPage />
}

export function LaboratoriesRoute() {
  return <LaboratoriesMasterPage />
}

export function BisBranchOfficesRoute() {
  return <BisBranchOfficesMasterPage />
}

export function EmailToolsRoute() {
  return <EmailToolsPage />
}

export function MailRoute() {
  return <MailPage />
}

export function CmsToolsRoute() {
  return <CmsToolsPage />
}

export function ClaudeConnectorRoute() {
  return <ClaudeConnectorPage />
}

export function EmailLogRoute() {
  return (
    <RequireLaboratoryDirector>
      <EmailLogPage />
    </RequireLaboratoryDirector>
  )
}

export function ChangeHistoryRoute() {
  return (
    <RequireLaboratoryDirector>
      <ChangeHistoryPage />
    </RequireLaboratoryDirector>
  )
}

export function StandardsLibraryRoute() {
  return (
    <RequireLaboratoryDirector>
      <StandardsLibraryPage />
    </RequireLaboratoryDirector>
  )
}

export function ApiKeysRoute() {
  return (
    <RequireLaboratoryDirector>
      <ApiKeysPage />
    </RequireLaboratoryDirector>
  )
}
