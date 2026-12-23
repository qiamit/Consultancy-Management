import type { AuditRelatedTable } from '@/lib/auditApi'

/**
 * What the Change History dialog shows for a BIS licence / application and for a client:
 * the child tables that belong to the record, and the labels the screens use for its columns.
 * Module-level constants on purpose: the dialog reloads when these change identity.
 */

/** Module data (each module saves one row per licence) and uploaded files of a licence. */
export const BIS_LICENCE_AUDIT_RELATED: AuditRelatedTable[] = [
  {
    table: 'bis_project_module_data',
    foreignKey: 'bis_project_id',
    label: 'Module Data',
    nameColumn: 'module_kind',
    matchLiveIds: true,
  },
  // Files are added and removed, hardly ever edited: found through the licence id in the stored row.
  { table: 'bis_project_files', foreignKey: 'bis_project_id', label: 'File', nameColumn: 'file_name' },
  { table: 'bis_licence_yearly_renewals', foreignKey: 'project_id', label: 'Yearly Renewal', nameColumn: 'due_date' },
]

export const BIS_LICENCE_AUDIT_LABELS: Record<string, string> = {
  client_id: 'Client',
  is_code_id: 'IS Code',
  certification_scheme_id: 'Scheme',
  factory_site_id: 'Factory Site',
  bis_office_id: 'BIS Branch Office',
  licence_status_id: 'Licence Status',
  project_kind: 'Type of Project',
  title: 'Title',
  status: 'Status',
  application_stage: 'Application Stage',
  cm_l_digits: 'CM/L Number',
  license_number: 'Licence Number',
  license_validity_date: 'Licence Validity',
  annual_renewal_due: 'Yearly Renewal Due',
  next_action: 'Next Action',
  next_action_date: 'Next Action Date',
  granted_date: 'Granted Date',
  application_number: 'Application Number',
  application_date: 'Application Date',
  application_process: 'Application Process',
  inspection_date: 'Inspection Date',
  type_of_inspection: 'Type of Inspection',
  billing_amount: 'Billing Amount',
  billing_frequency: 'Billing Frequency',
  case_handled_by: 'Case Handled By',
  case_referred_by: 'Case Referred By',
  is_qe_managed: 'QE Managed',
  notes: 'Scope / Notes',
  inclusion_in_progress: 'Inclusion in Progress',
  inclusion_scope_draft: 'Inclusion New Scope',
  portal_user_id: 'Manak User ID',
  portal_password_set: 'Manak Password Saved',
  // bis_licence_yearly_renewals
  due_date: 'Renewal Due',
  done_on: 'Done On',
  next_due: 'Next Renewal',
  old_validity: 'Old Validity',
  new_validity: 'New Validity',
  note: 'Note',
  // bis_project_files
  doc_kind: 'Document Type',
  file_name: 'File Name',
  file_size: 'File Size (Bytes)',
  mime_type: 'File Type',
}

/** Contacts and sites (registered office, factory) of a client. */
export const CLIENT_AUDIT_RELATED: AuditRelatedTable[] = [
  { table: 'client_contacts', foreignKey: 'client_id', label: 'Contact', nameColumn: 'name', matchLiveIds: true },
  { table: 'client_sites', foreignKey: 'client_id', label: 'Site', nameColumn: 'site_role', matchLiveIds: true },
]

export const CLIENT_AUDIT_LABELS: Record<string, string> = {
  company_name: 'Company Name',
  name: 'Name',
  gst_number: 'GST Number',
  pan: 'PAN',
  sector: 'Sector',
  company_type: 'Company Type',
  company_scale: 'Company Scale',
  contact_person_name: 'Contact Person',
  ceo_name: 'CEO / Managing Director',
  country_code: 'Country Code',
  mobile: 'Mobile',
  email: 'Email',
  address: 'Address',
  pin_code: 'PIN Code',
  district: 'District',
  city: 'City',
  state: 'State',
  country: 'Country',
  opening_balance: 'Opening Balance',
  balance_type: 'Balance Type',
  payment_term: 'Payment Term',
  remark: 'Remark',
  is_women_entrepreneur: 'Women Entrepreneur',
  women_entrepreneur: 'Women Entrepreneur',
  is_startup: 'Startup',
  startup_status: 'Startup',
  manak_user_id: 'Manak User ID',
  manak_password_set: 'Manak Password Saved',
  client_status: 'Client Status',
  // client_contacts / client_sites
  contact_role: 'Contact Role',
  designation: 'Designation',
  site_role: 'Site',
  is_primary: 'Primary',
}
