const test = require('node:test');
const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const { CustomersService } = require('../dist/customers/customers.service');
const { OrdersService } = require('../dist/orders/orders.service');
const { OrderNotesService } = require('../dist/orders/order-notes.service');
const { crmEvents } = require('../dist/auth/overview');
const { PaymentsService } = require('../dist/payments/payments.service');
const { RefundsService } = require('../dist/refunds/refunds.service');
const { ReportsService } = require('../dist/reports/reports.service');
const { CommissionsService } = require('../dist/commissions/commissions.service');
const { LedgerService } = require('../dist/ledger/ledger.service');
const { AuditService } = require('../dist/audit/audit.service');
const { ChannelsService } = require('../dist/channels/channels.service');
const { ChannelsController } = require('../dist/channels/channels.controller');
const { backfillSharedSales } = require('../scripts/backfill-shared-sales');

const url = process.env.TEST_DATABASE_URL;
if (url) {
  const target = new URL(url);
  assert.ok(['localhost', '127.0.0.1'].includes(target.hostname), 'Integration tests require loopback PostgreSQL');
  assert.equal(target.pathname, '/crm_shared_sales_test', 'Use the dedicated disposable test database');
}
const rejectsStatus = (status) => (error) => error.getStatus?.() === status;

test('shared sales end-to-end with real PostgreSQL', { skip: !url }, async (t) => {
  const db = new PrismaClient({ datasourceUrl: url });
  t.after(() => db.$disconnect());
  // The guarded database above is disposable and never uses DATABASE_URL from .env.
  await db.$executeRawUnsafe('TRUNCATE "User", "Customer", "Channel", "Product", "AcquisitionChannel", "AuditLog", "Notification", "Attachment", "ImpersonationLog" RESTART IDENTITY CASCADE');
  const passwordHash = await bcrypt.hash('local-shared-sales-test', 4);
  const users = {};
  for (const [key, role] of Object.entries({ admin: 'ADMIN', market: 'MARKET', a: 'SALES', b: 'SALES', c: 'SALES', supervisor: 'BUSINESS_SUPERVISOR' })) {
    users[key] = await db.user.create({ data: { username: `shared_${key}`, name: `测试-${key}`, role, passwordHash } });
  }
  const { admin, market, a, b, c, supervisor } = users;
  const channels = [];
  for (let i = 1; i <= 2; i++) channels.push(await db.channel.create({ data: {
    channelNo: `QD00000${i}`, name: i === 1 ? '行知测试渠道' : '一嘉一测试渠道', channelType: 'ENTERPRISE',
    defaultCommissionRate: 20, fundSettlementMode: 'AGENT_NET', settlementCondition: 'ON_SIGN',
  } }));
  const acquisition = await db.acquisitionChannel.create({ data: { name: '测试自获取' } });
  const personalAcquisition = await db.acquisitionChannel.create({ data: { name: '个人渠道' } });
  const product = await db.product.create({ data: { name: '测试项目', standardPrice: 10000, currency: 'CNY' } });
  const customers = new CustomersService(db);
  const commissions = new CommissionsService(db, new LedgerService(db), new AuditService(db));
  const orders = new OrdersService(db, customers, commissions);
  const payments = new PaymentsService(db, commissions);
  const reports = new ReportsService(db);
  const legacy = await db.customer.create({ data: {
    customerNo: 'KH000001', name: '历史客户', sourceCategory: 'SELF', enteredById: market.id, ownerUserId: a.id,
  } });
  const ownerless = await db.customer.create({ data: {
    customerNo: 'KH000002', name: '历史未分配', sourceCategory: 'SELF', enteredById: market.id,
  } });
  const oldOrders = [];
  for (const customer of [legacy, ownerless]) oldOrders.push(await db.order.create({ data: {
    orderNo: `DD00000${customer.id}`, customerId: customer.id, productId: product.id, currency: 'CNY',
    signedAt: new Date('2020-01-01'), fundSettlementMode: 'COMPANY_DIRECT',
    originalPrice: 100, receivableAmount: 100, paidAmount: 10, unpaidAmount: 90,
  } }));
  await t.test('backfill preserves original ownership, money and unassigned history; rerun is idempotent', async () => {
    const first = await backfillSharedSales(db);
    assert.deepEqual(first, { normalized: 2, memberships: 1, orderSnapshots: 2 });
    assert.equal(await db.orderSales.count(), 1);
    assert.equal((await db.order.findUnique({ where: { id: oldOrders[0].id } })).paidAmount.toNumber(), 10);
    assert.deepEqual(await backfillSharedSales(db), { normalized: 0, memberships: 0, orderSnapshots: 0 });
  });
  const identity = { name: '张三', sourceCategory: 'ENTERPRISE_THIRD_PARTY', channelId: channels[0].id };
  let shared;
  await t.test('ordinary sales creates for self, duplicate hints do not expose contacts, same names in other channels stay separate', async () => {
    shared = await customers.create(a, { ...identity, phone: 'private-test-phone', salesUserIds: [b.id] });
    const matches = await customers.findDuplicates(b, identity);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].canOpen, false);
    assert.equal(matches[0].alreadyResponsible, false);
    assert.deepEqual(matches[0].salesOwners.map((u) => u.id), [a.id]);
    assert.equal('phone' in matches[0], false);
    await assert.rejects(customers.create(b, { ...identity, force: true }), rejectsStatus(409));
    const other = await customers.create(b, { ...identity, channelId: channels[1].id });
    assert.notEqual(other.id, shared.id);
    assert.deepEqual((await customers.findDuplicates(b, identity)).map((match) => match.id), [shared.id]);
    const sameName = await customers.create(b, { ...identity, distinctReason: '同名同渠道，另一位同学' });
    assert.notEqual(sameName.id, shared.id);
    assert.equal((await customers.findDuplicates(b, identity)).length, 2);
    assert.equal(await db.auditLog.count({ where: { action: 'CREATE_DISTINCT_CUSTOMER', reason: '同名同渠道，另一位同学' } }), 1);
  });
  await t.test('concurrent duplicate creates yield one customer and one conflict', async () => {
    const result = await Promise.allSettled([a, b].map((user) => customers.create(user, { ...identity, name: '并发录入测试' })));
    assert.equal(result.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(result.find((r) => r.status === 'rejected').reason.getStatus(), 409);
    assert.equal(await db.customer.count({ where: { name: '并发录入测试' } }), 1);
  });
  await t.test('self-acquired identity uses the personal default and preserves manually chosen channels', async () => {
    const own = await customers.create(supervisor, { name: '自主测试', sourceCategory: 'SELF', acquisitionChannelId: acquisition.id });
    assert.equal((await customers.get(supervisor, own.id)).salesOwners[0].id, supervisor.id);
    assert.equal(own.acquisitionChannelId, acquisition.id);
    assert.deepEqual(await customers.findDuplicates(b, { name: '自主测试', sourceCategory: 'SELF' }), []);
    const personal = await customers.create(supervisor, { name: '自主测试', sourceCategory: 'SELF' });
    assert.equal(personal.acquisitionChannelId, personalAcquisition.id);
    const hint = await customers.findDuplicates(b, { name: '自主测试', sourceCategory: 'SELF' });
    assert.equal(hint[0].customerNo, personal.customerNo);
    assert.equal(hint[0].matchReason, '同名同渠道');
  });
  await t.test('joining is scoped to the chosen identity, idempotent, audited and notifies existing owners', async () => {
    await assert.rejects(customers.joinSales(c, shared.id, { ...identity, channelId: channels[1].id }), rejectsStatus(409));
    await assert.rejects(customers.joinSales(admin, shared.id, identity), rejectsStatus(403));
    const results = await Promise.all([customers.joinSales(b, shared.id, identity), customers.joinSales(b, shared.id, identity)]);
    assert.equal(results.filter((result) => result.alreadyResponsible).length, 1);
    const updated = await customers.get(b, shared.id);
    assert.equal(updated.customerNo, shared.customerNo);
    assert.equal(updated.phone, 'private-test-phone');
    assert.equal(updated.enteredById, a.id);
    assert.deepEqual(updated.salesOwners.map((u) => u.id), [a.id, b.id]);
    assert.equal(await db.auditLog.count({ where: { relatedId: shared.id, action: 'JOIN_CUSTOMER_SALES' } }), 1);
    assert.equal(await db.notification.count({ where: { userId: a.id, relatedId: shared.id, type: 'SHARED_SALES_JOINED' } }), 1);
  });
  await t.test('both sales can access the customer; an unrelated seller cannot access it even through search', async () => {
    for (const user of [a, b]) assert.ok((await customers.list(user, { all: '1', search: '张三' })).items.some((row) => row.id === shared.id));
    assert.equal((await customers.list(c, { all: '1', search: '张三' })).items.length, 0);
    await assert.rejects(customers.get(c, shared.id), rejectsStatus(404));
  });
  await t.test('stale writes are rejected and edits and followups retain their actual operator', async () => {
    const before = await customers.get(a, shared.id);
    await customers.update(a, shared.id, { expectedUpdatedAt: before.updatedAt.toISOString(), intentionLevel: 'A' });
    await assert.rejects(customers.update(b, shared.id, { expectedUpdatedAt: before.updatedAt.toISOString(), intentionLevel: 'B' }), rejectsStatus(409));
    let current = await customers.get(b, shared.id);
    await customers.addFollowUp(b, shared.id, { expectedUpdatedAt: current.updatedAt.toISOString(), method: 'WECHAT', content: '乙的跟进记录' });
    current = await customers.get(a, shared.id);
    assert.equal(current.intentionLevel, 'A');
    assert.equal(current.followUps[0].operatorName, b.name);
    assert.ok(current.changes.some((change) => change.operatorId === a.id && change.fieldName === 'intentionLevel' && change.newValue === '"A"'));
    await assert.rejects(customers.update(a, shared.id, { expectedUpdatedAt: current.updatedAt.toISOString(), name: '不允许销售改名' }), rejectsStatus(403));
  });
  let sharedOrders;
  await t.test('simultaneous joint-sales orders get distinct numbers and freeze both sales at signing', async () => {
    sharedOrders = await Promise.all([
      orders.create(a, { customerId: shared.id, productId: product.id, currency: 'CNY', unitPrice: 10000, firstPaymentAmount: 2000, tailPaymentAmount: 8000, signedAt: '2098-04-12' }),
      orders.create(b, { customerId: shared.id, productId: product.id, currency: 'JPY', unitPrice: 100000, firstPaymentAmount: 100000, signedAt: '2098-04-13' }),
    ]);
    assert.notEqual(sharedOrders[0].orderNo, sharedOrders[1].orderNo);
    const paymentNos = sharedOrders.flatMap((order) => order.payments.map((payment) => payment.paymentNo));
    assert.equal(new Set(paymentNos).size, 3);
    for (const order of sharedOrders) assert.deepEqual(order.salesOwners.map((owner) => owner.id).sort(), [a.id, b.id]);
    for (const order of sharedOrders) {
      const payment = order.payments.find((p) => p.remark === '首款');
      await payments.confirm(admin, payment.id);
    }
  });
  await t.test('one admin note keeps multiple screenshots in order and enforces access on every image', async () => {
    const notes = new OrderNotesService(db);
    const [order, other] = sharedOrders;
    const buffer = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const image = { buffer, mimetype: 'application/octet-stream', size: buffer.length };
    const otherBuffer = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    const second = { ...image, buffer: otherBuffer, size: otherBuffer.length };
    const images = [image, second];
    const note = { body: '  订单凭证  ', requestId: crypto.randomUUID() };
    await assert.rejects(notes.add(a, order.id, note, images), rejectsStatus(403));
    await assert.rejects(notes.add(admin, order.id, { ...note, body: '  ' }, images), rejectsStatus(400));
    await assert.rejects(notes.add(admin, order.id, note, Array(10).fill(image)), rejectsStatus(400));
    await assert.rejects(notes.add(admin, order.id, note, [image, {
      ...image, mimetype: 'image/png', buffer: Buffer.from('invalid'),
    }]), rejectsStatus(400));
    assert.equal(await db.orderNote.count({ where: { orderId: order.id } }), 0);
    const [created, retry] = await Promise.all([1, 2].map(() => notes.add(admin, order.id, note, images)));
    assert.deepEqual(retry, created);
    assert.equal(created.screenshotCount, 2);
    assert.equal(await db.orderNoteScreenshot.count({ where: { noteId: created.id } }), 2);
    assert.equal(created.imageType, 'image/png');
    assert.equal(created.body, '订单凭证');
    assert.equal(created.author.name, admin.name);
    assert.equal('screenshot' in created, false);
    assert.equal('screenshots' in created, false);
    await assert.rejects(notes.add(admin, order.id, note), rejectsStatus(409));
    await assert.rejects(notes.add(admin, order.id, note, [image]), rejectsStatus(409));
    await assert.rejects(notes.add(admin, order.id, note, [second, image]), rejectsStatus(409));
    const text = await notes.add(admin, order.id, { body: '单独的文字', requestId: crypto.randomUUID() });
    assert.equal(text.screenshotCount, 0);
    const detail = await orders.get(b, order.id);
    assert.deepEqual(detail.notes, [text, created]);
    assert.equal(detail.remark, order.remark);
    assert.equal(detail.receivableAmount.toString(), order.receivableAmount.toString());
    assert.equal(await db.auditLog.count({ where: { action: 'ADD_ORDER_NOTE', relatedId: order.id } }), 2);
    const { events } = await crmEvents(db, { start: new Date(Date.now()-3600000), end: new Date(Date.now()+3600000) });
    const reminders = events.filter(e=>e.change==='orderChange' && e.k==='orderNote');
    assert.equal(reminders.length, 2);
    assert.ok(reminders.some(e=>e.alert[1]===order.orderNo+' · 2 张截图' && e.who===admin.name));
    assert.equal(reminders.filter(e=>e.action==='新增订单备注').length,1);
    assert.equal(events.filter(e=>e.k==='payment' && e.change).length,0);
    assert.equal(events.filter(e=>e.k==='receipt' && e.change==='orderChange').length,2);
    assert.equal(buffer.equals((await notes.screenshot(a, order.id, created.id)).bytes), true);
    assert.equal(otherBuffer.equals((await notes.screenshot(b, order.id, created.id, 2)).bytes), true);
    await assert.rejects(notes.screenshot(c, order.id, created.id, 2), rejectsStatus(404));
    await assert.rejects(notes.screenshot(admin, other.id, created.id, 2), rejectsStatus(404));
    await assert.rejects(notes.screenshot(admin, order.id, created.id, 3), rejectsStatus(404));
    await assert.rejects(notes.screenshot(admin, order.id, created.id, 0), rejectsStatus(404));
    await assert.rejects(notes.screenshot(admin, order.id, text.id), rejectsStatus(404));
  });
  await t.test('existing inline screenshots and new single-image notes share the first-image URL', async () => {
    const notes = new OrderNotesService(db);
    const orderId = sharedOrders[0].id;
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const image = { buffer: bytes, mimetype: 'image/png', size: bytes.length };
    const previous = { requestId: crypto.randomUUID(), body: '原有单图' };
    const old = await db.orderNote.create({ data: {
      ...previous, orderId, authorId: admin.id, imageType: 'image/png', screenshot: bytes,
    } });
    const current = await notes.add(admin, orderId, { requestId: crypto.randomUUID(), body: '新单图' }, [image]);
    const detail = await orders.get(a, orderId);
    for (const id of [old.id, current.id]) {
      const summary = detail.notes.find(row => row.id === id);
      assert.equal(summary.screenshotCount, 1);
      assert.equal(summary.imageType, 'image/png');
      assert.equal('screenshot' in summary, false);
      assert.ok(bytes.equals((await notes.screenshot(a, orderId, id)).bytes));
      await assert.rejects(notes.screenshot(a, orderId, id, 2), rejectsStatus(404));
    }
    assert.equal((await notes.add(admin, orderId, previous, [image])).id, old.id);
  });
  await t.test('concurrent extra collections keep unique numbers and pending amounts stay out of cash', async () => {
    const created = await Promise.all([a, b].map((user) => payments.create(user, { orderId: sharedOrders[0].id, amount: 10 })));
    assert.notEqual(created[0].paymentNo, created[1].paymentNo);
    assert.ok(created.every((payment) => payment.confirmStatus === 'PENDING'));
  });
  await t.test('CNY and JPY company totals count once while both sales get full shared performance', async () => {
    const finance = await reports.finance({ period: 'month', month: '2098-04' });
    const cny = finance.summary.find((row) => row.currency === 'CNY');
    const jpy = finance.summary.find((row) => row.currency === 'JPY');
    assert.equal(cny.orderCount, 1);
    assert.equal(cny.confirmedReceived, 2000);
    assert.equal(cny.companyActualReceived, 1600);
    assert.equal(cny.balance, 1600);
    assert.equal(jpy.orderCount, 1);
    assert.equal(jpy.companyActualReceived, 80000);
    assert.equal(jpy.balance, 80000);
    for (const user of [a, b]) for (const summary of finance.summary) {
      const row = finance.bySales.find((r) => r.salesUserId === user.id && r.currency === summary.currency);
      assert.equal(row.orderCount, 1);
      assert.equal(row.sharedOrderCount, 1);
      assert.equal(row.companyActualReceived, summary.companyActualReceived);
    }
    assert.equal(finance.byProduct.reduce((sum, row) => sum + row.orderCount, 0), 2);
    const stats = await reports.sales({ period: 'month', month: '2098-04' });
    assert.equal(stats.find((row) => row.ownerUserId === 0).signedCount, 2);
    for (const user of [a, b]) assert.equal(stats.find((row) => row.ownerUserId === user.id).sharedSignedCount, 2);
    const annual = await reports.finance({ period: 'year', year: '2098' });
    assert.deepEqual(annual.summary, finance.summary);
  });
  await t.test('later membership changes never reattribute historical orders or unassigned history', async () => {
    for (const customer of [shared, legacy, ownerless]) {
      const before = await customers.get(admin, customer.id);
      await customers.assign(admin, customer.id, { expectedUpdatedAt: before.updatedAt.toISOString(), salesUserIds: [b.id, c.id] });
    }
    await backfillSharedSales(db);
    assert.equal(await db.orderSales.count({ where: { orderId: oldOrders[1].id } }), 0);
    assert.deepEqual((await db.orderSales.findMany({ where: { orderId: oldOrders[0].id } })).map((member) => member.userId), [a.id]);
    for (const order of sharedOrders) assert.deepEqual((await orders.get(admin, order.id)).salesOwners.map((owner) => owner.id).sort(), [a.id, b.id]);
    await assert.rejects(customers.get(a, shared.id), rejectsStatus(404));
    assert.equal((await customers.get(c, shared.id)).id, shared.id);
    const before = await customers.get(admin, shared.id);
    await assert.rejects(customers.assign(admin, shared.id, { expectedUpdatedAt: before.updatedAt.toISOString(), salesUserIds: [admin.id] }), rejectsStatus(400));
  });
  await t.test('sales channel options contain no commission configuration', async () => {
    const controller = new ChannelsController(new ChannelsService(db, commissions));
    const options = await controller.options(a);
    assert.ok(options.length);
    assert.deepEqual(Object.keys(options[0]).sort(), ['channelType', 'id', 'name']);
  });
  await t.test('disabling a sales account does not erase past attribution', async () => {
    await db.user.update({ where: { id: a.id }, data: { status: 'disabled' } });
    try {
      const rows = await reports.sales({ period: 'year', year: '2098' });
      assert.equal(rows.find((row) => row.ownerUserId === a.id).signedCount, 2);
      await assert.rejects(customers.joinSales(a, shared.id, identity), rejectsStatus(400));
    } finally { await db.user.update({ where: { id: a.id }, data: { status: 'active' } }); }
  });
  await t.test('aliases, editable real names and contract names have independent histories', async () => {
    const lead = await customers.create(a, { name: '小红书昵称', sourceCategory: 'SELF' });
    assert.equal(lead.realName, lead.name);
    const dto = { customerId: lead.id, productId: product.id, currency: 'CNY', firstPaymentAmount: 10000 };
    const first = await orders.create(a, dto);
    assert.equal(first.signedCustomerName, lead.name);
    const change = { ...dto, signedCustomerName: '  林同学  ', expectedRealName: lead.name };
    await assert.rejects(orders.create(c, change), rejectsStatus(404));
    await assert.rejects(orders.create(a, { ...change, signedCustomerName: ' ' }), rejectsStatus(400));
    const failing = new OrdersService(db, customers, { onOrderSigned() { throw new Error('rollback-test'); } });
    await assert.rejects(failing.create(a, change), /rollback-test/);
    assert.equal((await customers.get(a, lead.id)).realName, lead.name);
    assert.equal(await db.auditLog.count({ where: { relatedType: 'Customer', relatedId: lead.id, fieldName: 'realName' } }), 0);
    const second = await orders.create(a, change);
    const updated = await customers.get(a, lead.id);
    assert.equal(updated.name, lead.name);
    assert.equal(updated.realName, '林同学');
    assert.equal(second.signedCustomerName, updated.realName);
    assert.ok(updated.changes.some(change => change.fieldName === 'realName' && change.operatorId === a.id));
    assert.equal(await db.order.count({ where: { customerId: lead.id } }), 2);
    await assert.rejects(orders.create(a, { ...change, signedCustomerName: lead.name }), rejectsStatus(409));
    assert.equal(await db.order.count({ where: { customerId: lead.id } }), 2);
    await customers.update(a, lead.id, { expectedUpdatedAt: updated.updatedAt.toISOString(), realName: '林明' });
    for (const search of [lead.name, '林明']) {
      assert.deepEqual((await customers.list(a, { all: '1', search })).items.map(row => row.id), [lead.id]);
      assert.equal((await customers.list(c, { all: '1', search })).items.length, 0);
    }
    assert.equal((await customers.findDuplicates(b, { name: '林明', sourceCategory: 'SELF' })).length, 0);
    assert.equal((await orders.get(a, first.id)).signedCustomerName, lead.name);
    assert.equal((await payments.list(a, { orderId: second.id }))[0].order.signedCustomerName, '林同学');
    assert.equal((await orders.create(a, dto)).signedCustomerName, '林明');
  });
  await t.test('backfilling legacy names is repeatable and never rewrites known names or orders', async () => {
    const backfill = () => require('node:child_process').execFileSync(process.execPath, [
      require.resolve('prisma/build/index.js'), 'db', 'execute', '--schema', 'prisma/schema.prisma', '--file', 'scripts/backfill-customer-names.sql',
    ], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    backfill();
    assert.equal((await customers.get(admin, legacy.id)).realName, legacy.name);
    assert.equal((await orders.get(admin, oldOrders[0].id)).signedCustomerName, legacy.name);
    await db.customer.update({ where: { id: legacy.id }, data: { name: '更新的称呼', realName: '更新的真名' } });
    backfill();
    assert.equal((await customers.get(admin, legacy.id)).realName, '更新的真名');
    assert.equal((await orders.get(admin, oldOrders[0].id)).signedCustomerName, legacy.name);
  });
  await t.test('financial lists expose the current customer identity alongside the historical signing name', async () => {
    const lead = await customers.create(a, { ...identity, name: '搜索用称呼' });
    const order = await orders.create(a, {
      customerId: lead.id, productId: product.id, currency: 'CNY', firstPaymentAmount: 10000,
      signedCustomerName: '签约时姓名', expectedRealName: lead.name,
    });
    const before = await customers.get(a, lead.id);
    await customers.update(a, lead.id, { expectedUpdatedAt: before.updatedAt.toISOString(), realName: '现在的姓名' });
    const refunds = new RefundsService(db, customers, commissions, new LedgerService(db), new AuditService(db));
    await refunds.create(a, { orderId: order.id, nominalAmount: 500, reason: 'CUSTOMER' });
    const [orderPage, paymentRows, refundRows, commissionPage, cashPage] = await Promise.all([
      orders.list(a, { all: '1', customerId: String(lead.id) }),
      payments.list(a, { orderId: String(order.id) }),
      refunds.list(a, { orderId: String(order.id) }),
      commissions.list({ all: '1' }),
      commissions.cashAccounts({ all: '1' }),
    ]);
    for (const row of [orderPage.items[0], paymentRows[0], refundRows[0],
      commissionPage.items.find(item => item.orderId === order.id), cashPage.items.find(item => item.orderId === order.id)]) {
      assert.equal(row.customer.name, lead.name);
      assert.equal(row.customer.customerNo, lead.customerNo);
      assert.equal(row.customer.realName, '现在的姓名');
      assert.equal(row.signedCustomerName ?? row.order?.signedCustomerName, '签约时姓名');
    }
  });
  await t.test('channel drilldowns match all dashboard buckets, including retired sources and repeated orders', async () => {
    const same = await db.acquisitionChannel.create({ data: { name: channels[0].name } });
    const deletedAt = new Date();
    await db.acquisitionChannel.update({ where: { id: acquisition.id }, data: { deletedAt } });
    await db.channel.update({ where: { id: channels[1].id }, data: { deletedAt } });
    await db.customer.createMany({ data: Array.from({ length: 28 }, (_, i) => ({
      name: '测试' + i, customerNo: 'BUCKET' + i, sourceCategory: 'SELF',
      acquisitionChannelId: same.id, enteredById: market.id, deletedAt: i === 0 ? deletedAt : null,
    })) });
    const clients = await db.customer.findMany({ where: { acquisitionChannelId: same.id }, orderBy: { id: 'asc' } });
    for (const [index, customerId] of [clients[0].id, clients[1].id, clients[1].id, clients[1].id].entries()) {
      await db.order.create({ data: {
        orderNo: 'BUCKET' + index, customerId, productId: product.id, currency: 'CNY',
        signedAt: new Date('2021-01-01'), fundSettlementMode: 'COMPANY_DIRECT', deletedAt: index === 3 ? deletedAt : null,
        originalPrice: 100, receivableAmount: 100, paidAmount: 10, unpaidAmount: 90,
      } });
    }
    const rows = await reports.channelLeadStats();
    for (const row of rows) {
      for (const [kind, expected] of [['customers',row.customerCount],['orders',row.signedCount]]) {
        const details = await reports.channelRecords({ channel:row.key, kind });
        assert.equal(details.total, expected, row.key);
        assert.equal(details.items.length, Math.min(25,expected));
      }
    }
    const channel = 'acq:' + same.id;
    assert.equal((await reports.channelRecords({channel, kind:'customers', page:'2'})).items.length, 2);
    const orders = await reports.channelRecords({channel, kind:'orders'});
    assert.deepEqual(orders.items.map(o=>o.customer.id), [clients[1].id,clients[1].id]);
    await assert.rejects(reports.channelRecords({channel:'missing:any',kind:'customers'}), rejectsStatus(400));
  });
  await t.test('retirement preserves the original customer, blocks stale assignments and requires a current channel to sign', async () => {
    const channelService = new ChannelsService(db, commissions);
    const before = await customers.create(a, { ...identity, name: '保留历史来源' });
    await db.channel.update({ where: { id: identity.channelId }, data: { cooperationStatus: 'TERMINATED', name: '校区待确认' } });
    assert.ok(!(await channelService.options()).some(c => c.id === identity.channelId));
    await assert.rejects(customers.create(a, { ...identity, name: '错误新来源' }), /渠道已停用/);
    const preserved = await customers.update(a, before.id, {
      expectedUpdatedAt: before.updatedAt.toISOString(), sourceCategory: identity.sourceCategory,
      channelId: before.channelId, acquisitionChannelId: null, realName: '历史客户核对',
    });
    assert.equal(preserved.channelId, before.channelId);
    assert.equal(preserved.channelNameSnapshot, before.channelNameSnapshot);
    await assert.rejects(orders.create(a, {
      customerId: before.id, productId: product.id, firstPaymentAmount: 10000, signedAt: '2026-12-15',
    }), /原渠道已停用/);
    const active = await channelService.create({ name: '广州行知', channelType: 'ENTERPRISE', defaultCommissionRate: 20 });
    const moved = await customers.update(a, before.id, {
      expectedUpdatedAt: preserved.updatedAt.toISOString(), channelId: active.id,
    });
    assert.equal(moved.channelId, active.id);
    await assert.rejects(customers.update(a, before.id, {
      expectedUpdatedAt: moved.updatedAt.toISOString(), channelId: identity.channelId,
    }), /渠道已停用/);
  });
  await t.test('overview groups multi-field edits and reports each order and lead operation once', async () => {
    const lead = await customers.create(a, { name:'变更提醒测试', sourceCategory:'SELF' });
    const edit = await customers.update(a,lead.id,{expectedUpdatedAt:lead.updatedAt.toISOString(),phone:'13300000000',remark:'private'});
    await customers.addFollowUp(a,lead.id,{expectedUpdatedAt:edit.updatedAt.toISOString(),method:'WECHAT',content:'跟进一次'});
    await db.attachment.create({data:{relatedType:'Customer',relatedId:lead.id,uploadedById:a.id,fileName:'private',fileUrl:'private'}});
    const dto = {customerId:lead.id,productId:product.id,currency:'CNY',firstPaymentAmount:10000};
    const order = await orders.create(a,dto);
    await orders.update(a,order.id,{remark:'private',contractNo:'HT-UPDATE'});
    await orders.update(a,order.id,{remark:'private',contractNo:'HT-UPDATE'});
    await orders.startService(a,order.id);
    await orders.completeService(a,order.id);
    const pending = await orders.create(a,dto);
    const payment = pending.payments[0];
    await payments.update(a,payment.id,{method:'微信'});
    await payments.remove(a,payment.id);
    const refunds = new RefundsService(db,customers,commissions,new LedgerService(db),new AuditService(db));
    const request = await refunds.create(a,{orderId:pending.id,nominalAmount:500,reason:'CUSTOMER'});
    await refunds.reject(admin,request.id);
    await refunds.remove(admin,request.id);
    const other = await refunds.create(a,{orderId:pending.id,nominalAmount:100,reason:'CUSTOMER'});
    await refunds.approve(admin,other.id);
    await orders.remove(admin,pending.id);
    await db.auditLog.create({data:{relatedType:'Order',relatedId:order.id,action:'LINK_PROFILE_SERVICE',reason:'示例教务'}});
    await customers.remove(admin,lead.id);
    const { events } = await crmEvents(db,{start:new Date(Date.now()-3600000),end:new Date(Date.now()+3600000)});
    const rows=events.filter(e=>e.subject===lead.name);
    for(const action of ['更新客户资料','客户跟进','新增线索附件','删除线索','更新订单资料','订单开始服务','订单完成服务',
      '修改待确认收款','删除待确认收款','通过退款审核','拒绝退款','删除退款申请','删除订单','关联学管服务']){
      const found=rows.filter(e=>e.action===action);
      assert.equal(found.length,1,action);
      assert.ok(found[0].change&&found[0].alert);
    }
    assert.ok(rows.find(e=>e.action==='客户跟进').fields.some(([key])=>key==='同步更新'));
    assert.equal(rows.filter(e=>e.action==='申请退款'&&e.change==='orderChange').length,2);
    assert.equal(rows.find(e=>e.action==='关联学管服务').who,'示例教务');
    assert.equal(new Set(rows.map(e=>e.id)).size,rows.length);
    assert.doesNotMatch(JSON.stringify(rows),/13300000000|private|跟进一次/);
  });

  await t.test('detail edits validate permissions, save assignments atomically and support clearing fields', async () => {
    const lead = await customers.create(a, { name: '客户资料编辑测试', sourceCategory: 'SELF' });
    const base = { expectedUpdatedAt: lead.updatedAt.toISOString() };
    const data = {
      ...base, name: '更新后的称呼', realName: '测试姓名', nickname: '昵称', phone: '123', wechat: 'wx',
      email: 'crm@example.test', countryRegion: '日本', educationLevel: '本科', targetStage: '硕士',
      targetStartTime: '2027-04', marketOwnerName: '市场测试', salesUserIds: [a.id, b.id],
      intentionLevel: 'A', salesStage: 'CONTACTED', hasProblem: true, problemNote: '资料待核实',
      problemHandlerId: admin.id, score: 0, nextFollowUpAt: '2026-12-28T00:30:00.000Z', remark: '备注',
    };
    await assert.rejects(customers.update(a, lead.id, { ...base, salesUserIds: [b.id] }), rejectsStatus(403));
    await assert.rejects(customers.update(a, lead.id, { ...base, downstreamSalesUserId: b.id }), rejectsStatus(403));
    await assert.rejects(customers.update(admin, lead.id, { ...data, salesUserIds: [market.id] }), rejectsStatus(400));
    const unchanged = await customers.get(admin, lead.id);
    assert.equal(unchanged.name, lead.name);
    assert.equal(unchanged.updatedAt.toISOString(), base.expectedUpdatedAt);
    assert.equal(unchanged.changes.some(x => x.action === 'UPDATE_CUSTOMER'), false);
    await customers.update(admin, lead.id, data);
    const result = await customers.get(admin, lead.id);
    assert.deepEqual(result.salesOwners.map(o => o.id), data.salesUserIds);
    assert.equal(result.problemHandlerName, admin.name);
    assert.equal(result.nextFollowUpAt.toISOString(), data.nextFollowUpAt);
    assert.equal(result.targetStartTime, data.targetStartTime);
    assert.equal(result.marketOwnerName, data.marketOwnerName);
    assert.equal(result.score, 0);
    assert.ok(result.changes.some(x => x.fieldName === 'educationLevel' && x.operatorId === admin.id));
    assert.ok(result.changes.some(x => x.action === 'ASSIGN_CUSTOMER_SALES'));
    await assert.rejects(customers.update(admin, lead.id, data), rejectsStatus(409));
    await customers.update(admin, lead.id, {
      expectedUpdatedAt: result.updatedAt.toISOString(), nextFollowUpAt: null, salesStage: null, phone: null,
      salesUserIds: [], hasProblem: false, problemHandlerId: null, problemNote: null,
    });
    const cleared = await customers.get(admin, lead.id);
    assert.equal(cleared.nextFollowUpAt, null);
    assert.equal(cleared.phone, null);
    assert.equal(cleared.salesStage, null);
    assert.equal(cleared.hasProblem, false);
    assert.equal(cleared.problemHandlerId, null);
    assert.deepEqual(cleared.salesOwners, []);
    assert.equal(cleared.assignmentStatus, 'UNASSIGNED');
  });

  await t.test('channel correction on a completed and paid order is atomic, versioned and audited', async () => {
    const agent = await db.channel.create({ data: {
      channelNo: 'QD999999', name: '零分成渠道测试', channelType: 'ENTERPRISE',
      defaultCommissionRate: 0, fundSettlementMode: 'AGENT_NET', settlementCondition: 'ON_SIGN',
    } });
    const referral = await db.acquisitionChannel.create({ data: { name: '员工推荐测试' } });
    const lead = await customers.create(a, { ...identity, name: '渠道更正测试', channelId: agent.id });
    const order = await orders.create(a, { customerId: lead.id, productId: product.id, currency: 'CNY', firstPaymentAmount: 10000 });
    await payments.confirm(admin, order.payments[0].id);
    await orders.startService(a, order.id);
    await orders.completeService(a, order.id);
    const customer = await db.customer.findUniqueOrThrow({ where: { id: lead.id } });
    const dto = { expectedUpdatedAt: customer.updatedAt.toISOString(), sourceCategory: 'SELF', channelId: null,
      acquisitionChannelId: referral.id, salesUserIds: [b.id], remark: '更正渠道及负责人' };
    const where = { orderId: order.id };
    const receipts = await db.payment.findMany({ where });
    const before = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    let preview;
    await assert.rejects(customers.update(admin, lead.id, dto), e => {
      preview = e.getResponse();
      return preview.code === 'CHANNEL_REVIEW_REQUIRED';
    });
    assert.equal(preview.rows[0].received, 10000);
    assert.equal(preview.rows[0].status, 'COMPLETED');
    const unconfirmed = await customers.get(admin, lead.id);
    assert.equal(unconfirmed.channelId, agent.id);
    assert.equal(unconfirmed.remark, customer.remark);
    assert.deepEqual(unconfirmed.salesOwners.map(s => s.id), [a.id]);
    const reason = '测试交付后更正来源';
    const confirmed = { ...dto, channelPreviewFingerprint: preview.fingerprint, channelChangeReason: reason };
    const changed = await customers.update(admin, lead.id, confirmed);
    assert.equal(changed.acquisitionChannelId, referral.id);
    assert.equal(changed.channelId, null);
    assert.equal(changed.remark, dto.remark);
    assert.deepEqual((await customers.get(admin, lead.id)).salesOwners.map(s => s.id), [b.id]);
    const after = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    assert.equal(after.fundSettlementMode, 'COMPANY_DIRECT');
    assert.equal(after.hasCommission, false);
    assert.equal(after.status, before.status);
    assert.equal(after.paidAmount.toNumber(), 10000);
    assert.deepEqual(await db.payment.findMany({ where }), receipts);
    assert.equal(await db.commission.count({ where: { ...where, deletedAt: null } }), 0);
    assert.ok(await db.auditLog.count({ where: { relatedType: 'Order', relatedId: order.id, operatorId: admin.id, reason } }));
    await assert.rejects(customers.update(admin, lead.id, confirmed), rejectsStatus(409));
  });
});
