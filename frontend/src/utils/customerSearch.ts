export interface CustomerSearchIdentity {
  name?: string | null
  realName?: string | null
  customerNo?: string | null
}

interface CustomerRecord {
  customer?: CustomerSearchIdentity | null
  customerName?: string | null
  signedCustomerName?: string | null
  order?: { signedCustomerName?: string | null } | null
}

const normalize = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

export function filterByCustomer<T extends CustomerRecord>(rows: T[], search: string): T[] {
  const term = normalize(search)
  if (!term) return rows
  return rows.filter((row) => {
    const fields = [
      row.customer?.name ?? row.customerName,
      row.customer?.realName,
      row.customer?.customerNo,
      row.signedCustomerName ?? row.order?.signedCustomerName,
    ]
    return fields.some((field) => field != null && normalize(field).includes(term))
  })
}
