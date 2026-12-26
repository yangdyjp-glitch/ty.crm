const test = require('node:test')
const assert = require('node:assert/strict')
const ts = require('typescript')
const fs = require('node:fs')
const { outputText } = ts.transpileModule(fs.readFileSync(require.resolve('../src/api/customerEdit.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
})
const api = {}
new Function('require', 'exports', outputText)(require, api)
const { customerPatch, customerValues } = api
const customer = {
  id: 12, name: '客户甲', customerNo: 'TEST001', realName: null, mainStatus: 'SIGNED',
  sourceCategory: 'ENTERPRISE_THIRD_PARTY', channel: { id: 2, name: '历史渠道' },
  salesOwners: [{ id: 8 }, { id: 10 }], phone: '123', intentionLevel: 'A',
  createdAt: '2026-12-10T01:02:03Z', updatedAt: '2026-12-10T11:23:40.987Z',
  nextFollowUpAt: '2026-12-20T05:20:43Z', score: 7, hasProblem: true,
}
const initial = customerValues(customer)
const version = { expectedUpdatedAt: customer.updatedAt }

test('contact-only changes preserve unedited legacy fields, dates, channels and assignments', () => {
  assert.deepEqual(customerPatch(customer, { ...initial, phone: ' 456 ', salesUserIds: [10, 8] }), {
    ...version, phone: '456',
  })
  assert.deepEqual(customerPatch(customer, { name: initial.name, mainStatus: initial.mainStatus }), version)
})

test('explicit resets preserve zero and false and clear optional fields and all owners', () => {
  assert.deepEqual(customerPatch(customer, {
    ...initial, phone: ' ', intentionLevel: undefined, score: 0, hasProblem: false,
    salesUserIds: [], nextFollowUpAt: '',
  }), { ...version, phone: null, intentionLevel: null, score: 0, hasProblem: false,
    salesUserIds: [], nextFollowUpAt: null })
})

test('switching source clears the previous channel and keeps other edits in the same request', () => {
  assert.deepEqual(customerPatch(customer, {
    ...initial, sourceCategory: 'SELF', acquisitionChannelId: 16, remark: '核实来源',
  }), { ...version, sourceCategory: 'SELF', acquisitionChannelId: 16, channelId: null, remark: '核实来源' })
  const self = { ...customer, channel: null, sourceCategory: 'SELF', acquisitionChannel: { id: 16 } }
  assert.deepEqual(customerPatch(self, { ...customerValues(self), sourceCategory: 'INDIVIDUAL_THIRD_PARTY', channelId: 9 }),
    { ...version, sourceCategory: 'INDIVIDUAL_THIRD_PARTY', channelId: 9, acquisitionChannelId: null })
})

test('local follow-up time is submitted as an instant, while the discovery date stays date-only', () => {
  assert.deepEqual(customerPatch(customer, {
    nextFollowUpAt: '2026-12-29T10:15', discoveredAt: '2026-12-01',
  }), { ...version, nextFollowUpAt: new Date(2026, 11, 29, 10, 15).toISOString(), discoveredAt: '2026-12-01' })
})

test('inline changes submit a single field without replaying hidden or unrelated data', () => {
  for (const [key, value] of Object.entries({
    phone: null, nickname: '新昵称', mainStatus: 'NEW_LEAD', hasProblem: false,
    score: 0, marketOwnerName: '市场', salesUserIds: [], intentionLevel: null, remark: '多行\n备注',
  })) {
    assert.deepEqual(customerPatch(customer, { [key]: value }), { ...version, [key]: value })
  }
  assert.deepEqual(customerPatch(customer, { channelId: 8 }), {
    ...version, sourceCategory: customer.sourceCategory, channelId: 8, acquisitionChannelId: null,
  })
})

test('inline editing respects role limits for all labels, including empty fields', () => {
  const can = api.canEditCustomerField
  for (const key of Object.keys(api.customerFieldLabels)) {
    assert.equal(can('ADMIN', key), true)
    assert.equal(can('DOWNSTREAM_SALES', key), false)
    assert.equal(can(undefined, key), false)
    assert.equal(can('BUSINESS_SUPERVISOR', key), key !== 'downstreamSalesUserId')
    assert.equal(can('SALES', key), !['name', 'salesUserIds', 'marketOwnerName', 'downstreamSalesUserId'].includes(key))
    assert.equal(can('MARKET', key), !['name', 'downstreamSalesUserId', 'salesStage', 'score', 'nextFollowUpAt',
      'hasProblem', 'problemNote', 'problemHandlerId'].includes(key))
  }
})
