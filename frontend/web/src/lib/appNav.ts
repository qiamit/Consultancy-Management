import type { ElementType } from 'react'
import {
  FilePlus2,
  FileStack,
  RefreshCw,
  Ban,
  Eye,
  FolderKanban,
  CalendarX2,
  Users,
  BookOpen,
  Package,
  TestTube,
  Building2,
  Wallet,
  ShoppingBag,
  Receipt,
  Landmark,
  BarChart3,
  Mail,
  Inbox,
  Globe,
  Plug,
  Settings,
  HelpCircle,
  History,
  Library,
  KeyRound,
  ListChecks,
} from 'lucide-react'

/** Sidebar navigation. Module Access catalog is generated from this tree. */
export interface NavItem {
  label: string
  to?: string
  icon: ElementType
  clause?: string
  children?: NavItem[]
  requiredDesignations?: string[]
  /**
   * Opens for anyone who may open one of these modules. Such a page has no row of its own in Module Access: it only
   * gathers what the user can already see.
   */
  accessFrom?: string[]
}

export interface NavSection {
  title: string
  clause: string
  icon: ElementType
  items: NavItem[]
}

/** Primary ops modules shown in the left sidebar. Dashboard is a top-level link in GlobalLayout. */
export const SIDEBAR_NAV_SECTIONS: NavSection[] = [
  {
    title: 'BIS Operations',
    clause: 'bis-operations',
    icon: FolderKanban,
    items: [
      {
        label: 'Daily Work',
        to: '/bis/daily-work',
        icon: ListChecks,
        clause: 'bis-daily-work',
        accessFrom: ['/bis/license-renewals', '/bis/projects', '/bis/expired-licenses', '/bis/stop-marking', '/bis/new-applications'],
      },
      {
        label: 'BIS New Application',
        to: '/bis/new-applications',
        icon: FilePlus2,
        clause: 'bis-new-applications',
      },
      {
        label: 'BIS New Inclusion',
        to: '/bis/new-inclusion',
        icon: FileStack,
        clause: 'bis-new-inclusion',
      },
      {
        label: 'BIS License Renewals',
        to: '/bis/license-renewals',
        icon: RefreshCw,
        clause: 'bis-license-renewals',
      },
      {
        label: 'License Non-Conformity',
        to: '/bis/stop-marking',
        icon: Ban,
        clause: 'license-stop-marking',
      },
      {
        label: 'BIS Surveillances',
        to: '/bis/surveillance',
        icon: Eye,
        clause: 'bis-surveillance',
      },
      {
        label: 'All BIS Licenses',
        to: '/bis/projects',
        icon: FolderKanban,
        clause: 'bis-projects',
      },
      {
        label: 'Expired Licenses',
        to: '/bis/expired-licenses',
        icon: CalendarX2,
        clause: 'expired-licenses',
      },
    ],
  },
  {
    title: 'Masters',
    clause: 'masters',
    icon: Users,
    items: [
      {
        label: 'Client Master',
        to: '/masters/clients',
        icon: Users,
        clause: 'clients',
      },
      {
        label: 'IS Code Master',
        to: '/masters/is-codes',
        icon: BookOpen,
        clause: 'is-codes',
      },
      {
        label: 'Product & Services',
        to: '/masters/product-services',
        icon: Package,
        clause: 'products',
      },
      {
        label: 'Laboratory Master',
        to: '/masters/laboratories',
        icon: TestTube,
        clause: 'laboratories',
      },
      {
        label: 'BIS Branch Offices',
        to: '/masters/bis-branch-offices',
        icon: Building2,
        clause: 'bis-branch-offices',
      },
    ],
  },
  {
    title: 'Finance',
    clause: 'finance',
    icon: Wallet,
    items: [
      {
        label: 'Sale',
        icon: Wallet,
        clause: 'finance-sale',
        children: [
          {
            label: 'Quotation',
            to: '/finance/sale/quotation',
            icon: Wallet,
            clause: 'finance-quotation',
          },
          {
            label: 'Proforma Invoice',
            to: '/finance/sale/proforma-invoice',
            icon: Wallet,
            clause: 'finance-proforma',
          },
          {
            label: 'Tax Invoice',
            to: '/finance/sale/invoice',
            icon: Wallet,
            clause: 'finance-invoice',
          },
          {
            label: 'Credit Note',
            to: '/finance/sale/credit-note',
            icon: Wallet,
            clause: 'finance-credit-note',
          },
          {
            label: 'Sales Debit Note',
            to: '/finance/sale/debit-note',
            icon: Wallet,
            clause: 'finance-sales-debit',
          },
          {
            label: 'Payment Receipt',
            to: '/finance/sale/payment-receipt',
            icon: Wallet,
            clause: 'finance-payment',
          },
          {
            label: 'Refund Voucher',
            to: '/finance/sale/refund',
            icon: Wallet,
            clause: 'finance-refund',
          },
        ],
      },
      {
        label: 'Purchase',
        icon: ShoppingBag,
        clause: 'finance-purchase-group',
        children: [
          {
            label: 'Purchase Order',
            to: '/finance/purchase/order',
            icon: ShoppingBag,
            clause: 'finance-purchase-order',
          },
          {
            label: 'Purchase Bill',
            to: '/finance/purchase/bill',
            icon: ShoppingBag,
            clause: 'finance-purchase',
          },
          {
            label: 'Payment Made',
            to: '/finance/purchase/payment',
            icon: ShoppingBag,
            clause: 'finance-payment-made',
          },
          {
            label: 'Debit Note',
            to: '/finance/purchase/debit-note',
            icon: ShoppingBag,
            clause: 'finance-debit-note',
          },
        ],
      },
      {
        label: 'Expenses',
        to: '/finance/expense',
        icon: Receipt,
        clause: 'finance-expense',
      },
      {
        label: 'Inventory',
        to: '/finance/inventory',
        icon: Package,
        clause: 'finance-inventory',
      },
      {
        label: 'Ledger',
        to: '/finance/ledger',
        icon: BookOpen,
        clause: 'finance-ledger',
      },
      {
        label: 'Accounting',
        icon: Landmark,
        clause: 'finance-accounting',
        children: [
          {
            label: 'Chart of Accounts',
            to: '/finance/accounts',
            icon: Landmark,
            clause: 'finance-accounts',
          },
          {
            label: 'Manual Journal',
            to: '/finance/journal',
            icon: Landmark,
            clause: 'finance-journal',
          },
          {
            label: 'Statements',
            to: '/finance/statements',
            icon: Landmark,
            clause: 'finance-statements',
          },
        ],
      },
      {
        label: 'Reports',
        to: '/finance/reports',
        icon: BarChart3,
        clause: 'finance-reports',
      },
    ],
  },
]

/** Tools + Settings — shown in the header user-profile dropdown (not sidebar). */
export const PROFILE_MENU_SECTIONS: NavSection[] = [
  {
    title: 'Tools',
    clause: 'tools',
    icon: Mail,
    items: [
      {
        label: 'Email Assistant',
        to: '/mail',
        icon: Inbox,
        clause: 'mail',
      },
      {
        label: 'Email',
        to: '/tools/email',
        icon: Mail,
        clause: 'email',
      },
      {
        label: 'Website CMS',
        to: '/tools/cms',
        icon: Globe,
        clause: 'cms',
      },
      {
        label: 'Claude Connector',
        to: '/tools/mcp',
        icon: Plug,
        clause: 'claude-connector',
      },
    ],
  },
  {
    title: 'Settings',
    clause: 'settings',
    icon: Settings,
    items: [
      {
        label: 'Company Settings',
        to: '/settings/lab',
        icon: Settings,
        clause: 'company-settings',
      },
      {
        label: 'User Management',
        to: '/settings/users',
        icon: Users,
        clause: 'user-management',
      },
      {
        label: 'Module Access',
        to: '/settings/module-access',
        icon: Settings,
        clause: 'module-access',
      },
      {
        label: 'AI Settings',
        to: '/settings/ai',
        icon: Settings,
        clause: 'ai-settings',
      },
      {
        label: 'Email Log',
        to: '/settings/email-log',
        icon: Mail,
        clause: 'email-log',
      },
      {
        label: 'Change History',
        to: '/settings/change-history',
        icon: History,
        clause: 'change-history',
      },
      {
        label: 'Standards Library',
        to: '/settings/standards-library',
        icon: Library,
        clause: 'standards-library',
      },
      {
        label: 'API Keys',
        to: '/settings/api-keys',
        icon: KeyRound,
        clause: 'api-keys',
      },
      {
        label: 'Help',
        to: '/help',
        icon: HelpCircle,
        clause: 'help',
      },
      {
        label: 'Contact Us',
        to: '/contact',
        icon: Mail,
        clause: 'contact',
      },
    ],
  },
]

/** Full nav tree (sidebar + profile menu) for Module Access catalog. */
export const NAV_SECTIONS: NavSection[] = [...SIDEBAR_NAV_SECTIONS, ...PROFILE_MENU_SECTIONS]

export function flattenNavModules(): { key: string; label: string; section: string; accessFrom?: string[] }[] {
  const out: { key: string; label: string; section: string; accessFrom?: string[] }[] = []

  const walk = (items: NavItem[], section: string) => {
    for (const item of items) {
      if (item.to) {
        out.push({ key: item.to, label: item.label, section, accessFrom: item.accessFrom })
      }
      if (item.children?.length) walk(item.children, section)
    }
  }

  for (const section of NAV_SECTIONS) {
    walk(section.items, section.title)
  }
  return out
}
