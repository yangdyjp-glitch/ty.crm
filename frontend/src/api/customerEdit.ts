import dayjs from 'dayjs'

export type SourceCategory = 'SELF' | 'INDIVIDUAL_THIRD_PARTY' | 'ENTERPRISE_THIRD_PARTY'
type Reference = { id: number; name: string }

export interface EditableCustomer {
  id: number
  customerNo: string
  updatedAt: string
  createdAt: string
  name: string
  realName?: string | null
  nickname?: string | null
  phone?: string | null
  wechat?: string | null
  email?: string | null
  countryRegion?: string | null
  educationLevel?: string | null
  targetStage?: string | null
  targetStartTime?: string | null
  marketOwnerName?: string | null
  salesOwners: Reference[]
  downstreamSalesUserId?: number | null
  downstreamSalesName?: string | null
  mainStatus: string
  intentionLevel?: string | null
  salesStage?: string | null
  score?: number | null
  discoveredAt?: string | null
  nextFollowUpAt?: string | null
  hasProblem?: boolean
  problemHandlerId?: number | null
  problemHandlerName?: string | null
  problemNote?: string | null
  sourceCategory: SourceCategory
  channel?: Reference | null
  acquisitionChannel?: Reference | null
  remark?: string | null
}

export function customerValues(c: EditableCustomer) {
  return {
    name: c.name, realName: c.realName ?? c.name, nickname: c.nickname,
    phone: c.phone, wechat: c.wechat, email: c.email, countryRegion: c.countryRegion,
    educationLevel: c.educationLevel, targetStage: c.targetStage, targetStartTime: c.targetStartTime,
    marketOwnerName: c.marketOwnerName, salesUserIds: c.salesOwners.map(s => s.id),
    downstreamSalesUserId: c.downstreamSalesUserId,
    mainStatus: c.mainStatus, intentionLevel: c.intentionLevel, salesStage: c.salesStage, score: c.score,
    discoveredAt: dayjs(c.discoveredAt ?? c.createdAt).format('YYYY-MM-DD'),
    nextFollowUpAt: c.nextFollowUpAt ? dayjs(c.nextFollowUpAt).format('YYYY-MM-DDTHH:mm') : null,
    hasProblem: c.hasProblem, problemHandlerId: c.problemHandlerId, problemNote: c.problemNote,
    sourceCategory: c.sourceCategory, channelId: c.channel?.id ?? null,
    acquisitionChannelId: c.acquisitionChannel?.id ?? null, remark: c.remark,
  }
}

export type CustomerValues = ReturnType<typeof customerValues>
export type CustomerPatch = Partial<CustomerValues> & {
  expectedUpdatedAt: string
  channelPreviewFingerprint?: string
  channelChangeReason?: string
}

// Only registered fields participate. Preserve timestamps, legacy empty values
// and inactive channels verbatim unless the operator actually edits them.
export function customerPatch(c: EditableCustomer, values: Partial<CustomerValues>): CustomerPatch {
  const initial = customerValues(c)
  const changes: CustomerPatch = { expectedUpdatedAt: c.updatedAt }
  for (const key of Object.keys(values) as (keyof CustomerValues)[]) {
    if (key === 'sourceCategory' || key === 'channelId' || key === 'acquisitionChannelId') continue
    const raw = values[key]
    if (raw === initial[key]) continue
    if (key === 'salesUserIds') {
      const ids = values.salesUserIds ?? []
      if (ids.length !== initial.salesUserIds.length || ids.some(id => !initial.salesUserIds.includes(id))) {
        changes.salesUserIds = ids
      }
      continue
    }
    const value = typeof raw === 'string' ? raw.trim() || null : raw ?? null
    if (value === (initial[key] ?? null)) continue
    if (key === 'nextFollowUpAt') {
      changes.nextFollowUpAt = values.nextFollowUpAt ? dayjs(values.nextFollowUpAt).toISOString() : null
    } else {
      Object.assign(changes, { [key]: value })
    }
  }
  const source = values.sourceCategory ?? initial.sourceCategory
  const key = source === 'SELF' ? 'acquisitionChannelId' : 'channelId'
  if (source !== initial.sourceCategory || (key in values && (values[key] ?? null) !== initial[key])) {
    changes.sourceCategory = source
    changes.channelId = source === 'SELF' ? null : values.channelId
    changes.acquisitionChannelId = source === 'SELF' ? values.acquisitionChannelId : null
  }
  return changes
}
