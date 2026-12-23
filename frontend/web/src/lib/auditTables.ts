/**
 * The tables with a change history, as the Change History page shows them: what a row is called, the part of the app it
 * belongs to, the column that names it, and the record it hangs on (the client of an invoice, the invoice of a line).
 */

export type AuditArea = 'BIS' | 'Clients' | 'Sales' | 'Purchases & Expenses' | 'Accounts' | 'Masters' | 'Customer Portal' | 'Users & Access' | 'Settings'

export type AuditTable = {
  label: string
  area: AuditArea
  /** Column that names the row. */
  name?: string
  /** Column that points to the record the row belongs to; that record's table is `parentTable` (a client by default). */
  parent?: string
  parentTable?: string
}

export const AUDIT_TABLES: Record<string, AuditTable> = {
  bis_projects: { label: 'Licence / Application', area: 'BIS', name: 'cm_l_digits', parent: 'client_id' },
  bis_licence_yearly_renewals: { label: 'Yearly Renewal', area: 'BIS', name: 'due_date', parent: 'project_id', parentTable: 'bis_projects' },
  bis_renewal_applications: { label: 'Renewal Sheet', area: 'BIS', parent: 'client_id' },
  bis_renewal_reminder_settings: { label: 'Renewal Reminder Settings', area: 'BIS' },
  bis_stop_marking_cases: { label: 'BIS Notice', area: 'BIS', name: 'cm_l_digits', parent: 'client_id' },
  bis_sample_failure_replies: { label: 'Sample Failure Reply', area: 'BIS', name: 'cm_l_digits', parent: 'client_id' },
  license_surveillance: { label: 'Surveillance', area: 'BIS', name: 'cm_l_digits', parent: 'client_id' },
  bis_project_module_data: { label: 'Licence Module Data', area: 'BIS', name: 'module_kind', parent: 'bis_project_id', parentTable: 'bis_projects' },
  bis_project_files: { label: 'Licence File', area: 'BIS', name: 'file_name', parent: 'bis_project_id', parentTable: 'bis_projects' },

  clients: { label: 'Client', area: 'Clients', name: 'company_name' },
  client_contacts: { label: 'Client Contact', area: 'Clients', name: 'name', parent: 'client_id' },
  client_sites: { label: 'Client Site', area: 'Clients', name: 'site_role', parent: 'client_id' },
  client_certificate_files: { label: 'Client Certificate', area: 'Clients', name: 'file_name', parent: 'client_id' },

  quotations: { label: 'Quotation', area: 'Sales', name: 'quotation_number', parent: 'client_id' },
  quotation_line_items: { label: 'Quotation Line', area: 'Sales', name: 'description', parent: 'quotation_id', parentTable: 'quotations' },
  finance_proforma_invoices: { label: 'Proforma Invoice', area: 'Sales', name: 'proforma_invoice_number', parent: 'client_id' },
  finance_proforma_invoice_lines: { label: 'Proforma Invoice Line', area: 'Sales', name: 'item_description', parent: 'proforma_invoice_id', parentTable: 'finance_proforma_invoices' },
  finance_tax_invoices: { label: 'Tax Invoice', area: 'Sales', name: 'tax_invoice_number', parent: 'client_id' },
  finance_tax_invoice_lines: { label: 'Tax Invoice Line', area: 'Sales', name: 'item_description', parent: 'tax_invoice_id', parentTable: 'finance_tax_invoices' },
  finance_credit_notes: { label: 'Credit Note', area: 'Sales', name: 'credit_note_number', parent: 'client_id' },
  finance_credit_note_lines: { label: 'Credit Note Line', area: 'Sales', name: 'item_description', parent: 'credit_note_id', parentTable: 'finance_credit_notes' },
  finance_sales_debit_notes: { label: 'Sales Debit Note', area: 'Sales', name: 'sales_debit_note_number', parent: 'client_id' },
  finance_sales_debit_note_lines: { label: 'Sales Debit Note Line', area: 'Sales', name: 'item_description', parent: 'sales_debit_note_id', parentTable: 'finance_sales_debit_notes' },

  finance_purchase_orders: { label: 'Purchase Order', area: 'Purchases & Expenses', name: 'purchase_order_number', parent: 'client_id' },
  finance_purchase_order_lines: { label: 'Purchase Order Line', area: 'Purchases & Expenses', name: 'item_description', parent: 'purchase_order_id', parentTable: 'finance_purchase_orders' },
  finance_purchase_bills: { label: 'Purchase Bill', area: 'Purchases & Expenses', name: 'purchase_bill_number', parent: 'client_id' },
  finance_purchase_bill_lines: { label: 'Purchase Bill Line', area: 'Purchases & Expenses', name: 'item_description', parent: 'purchase_bill_id', parentTable: 'finance_purchase_bills' },
  finance_debit_notes: { label: 'Debit Note', area: 'Purchases & Expenses', name: 'debit_note_number', parent: 'client_id' },
  finance_debit_note_lines: { label: 'Debit Note Line', area: 'Purchases & Expenses', name: 'item_description', parent: 'debit_note_id', parentTable: 'finance_debit_notes' },
  finance_expenses: { label: 'Expense', area: 'Purchases & Expenses', name: 'expense_number', parent: 'client_id' },
  expense_categories: { label: 'Expense Category', area: 'Purchases & Expenses', name: 'name' },

  transactions: { label: 'Receipt / Payment', area: 'Accounts', name: 'receipt_number', parent: 'client_id' },
  finance_accounts: { label: 'Account', area: 'Accounts', name: 'account_name' },
  finance_bank_accounts: { label: 'Bank Account', area: 'Accounts', name: 'account_name' },
  finance_journals: { label: 'Journal', area: 'Accounts', name: 'journal_number' },
  finance_journal_lines: { label: 'Journal Line', area: 'Accounts', parent: 'journal_id', parentTable: 'finance_journals' },
  finance_period_lock: { label: 'Books Lock', area: 'Accounts' },
  document_series: { label: 'Number Series', area: 'Accounts', name: 'doc_type' },
  gst_rates: { label: 'GST Rate', area: 'Accounts', name: 'rate' },

  is_codes: { label: 'IS Code', area: 'Masters', name: 'is_number' },
  is_code_files: { label: 'IS Code File', area: 'Masters', name: 'file_name', parent: 'is_code_id', parentTable: 'is_codes' },
  test_parameters: { label: 'Test Parameter', area: 'Masters', name: 'test_name', parent: 'is_code_id', parentTable: 'is_codes' },
  products_services_master: { label: 'Product / Service', area: 'Masters', name: 'item_name' },
  laboratories: { label: 'Laboratory', area: 'Masters', name: 'name' },
  lab_accreditations: { label: 'Accreditation', area: 'Masters', name: 'accreditation_number' },
  accreditation_bodies: { label: 'Accreditation Body', area: 'Masters', name: 'name' },
  bis_offices: { label: 'BIS Office', area: 'Masters', name: 'name' },
  certification_schemes: { label: 'Certification Scheme', area: 'Masters', name: 'name' },
  licence_statuses: { label: 'Licence Status', area: 'Masters', name: 'name' },

  portal_customers: { label: 'Portal Login', area: 'Customer Portal', parent: 'client_id' },
  portal_licence_access: { label: 'Portal Licence Access', area: 'Customer Portal', parent: 'project_id', parentTable: 'bis_projects' },
  portal_services: { label: 'Portal Service', area: 'Customer Portal', parent: 'project_id', parentTable: 'bis_projects' },
  portal_service_payments: { label: 'Portal Payment', area: 'Customer Portal', name: 'reference', parent: 'project_id', parentTable: 'bis_projects' },

  user_profiles: { label: 'User', area: 'Users & Access', name: 'full_name' },
  module_access_rules: { label: 'Module Access', area: 'Users & Access', name: 'module_key' },
  email_accounts: { label: 'Email Account', area: 'Users & Access', name: 'email_address' },

  company_settings: { label: 'Company Profile', area: 'Settings' },
  lab_settings: { label: 'Company Settings', area: 'Settings' },
  lab_letterheads: { label: 'Letterhead', area: 'Settings', name: 'name' },
  lab_prefixes: { label: 'Number Prefix', area: 'Settings', name: 'name' },
  sale_document_signature_defaults: { label: 'Document Signature', area: 'Settings', name: 'document_kind' },
  website_settings: { label: 'Website Settings', area: 'Settings' },
  ai_settings: { label: 'AI Settings', area: 'Settings' },
  ai_models: { label: 'AI Model', area: 'Settings', name: 'display_name' },
  ai_skills: { label: 'AI Skill', area: 'Settings', name: 'name' },
}

export const AUDIT_AREAS = [...new Set(Object.values(AUDIT_TABLES).map((t) => t.area))]

export const auditTablesOf = (area: string) => Object.keys(AUDIT_TABLES).filter((table) => AUDIT_TABLES[table]!.area === area)
