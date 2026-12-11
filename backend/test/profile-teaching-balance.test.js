const test = require('node:test');
const assert = require('node:assert/strict');
const { teachingBalance } = require('../dist/orders/teaching-balance');
const { OrderProfileService } = require('../dist/orders/order-profile.service');

function course(hours, openingMinutes, durations) {
  return {
    serviceType: 'teaching', signedTeachingHours: hours, sharedTeachingService: false,
    teachingTime: { totalMinutes: hours * 60, openingMinutes },
    lessons: durations.map((minutes, i) => ({ id: 'L' + i, minutes })),
  };
}

test('credits the opening and each active lesson to the nearest half unit before summing', () => {
  const record = course(8, 90, [60, 30, 25, 30, 30, 30, 30]);
  record.lessons.push({ id: 'void', minutes: 120, voided: true });
  assert.deepEqual(teachingBalance([record]), { status: 'ready', signedMinutes: 480, openingMinutes: 90, usedMinutes: 330, remainingMinutes: 150 });
  record.lessons[0].minutes = 90;
  assert.equal(teachingBalance([record]).remainingMinutes, 120);
  record.lessons[0].voided = true;
  assert.equal(teachingBalance([record]).remainingMinutes, 210);
  assert.equal(teachingBalance([course(1, 0, [])]).remainingMinutes, 60);
  assert.equal(teachingBalance([course(1, 0, [60])]).remainingMinutes, 0);
  assert.equal(teachingBalance([course(1, 0.6, [19.8, 39.6])]).remainingMinutes, 0);
  assert.equal(teachingBalance([course(2, 0, [15, 15])]).usedMinutes, 60);
  assert.equal(teachingBalance([course(2, 0, [30])]).usedMinutes, 30);
  assert.equal(teachingBalance([course(4, 15, [0, 14.999, 44.999, 45, 75])]).usedMinutes, 210);
  assert.deepEqual(teachingBalance([course(125, 1320, [80, 120])]), {
    status: 'ready', signedMinutes: 7500, openingMinutes: 1320, usedMinutes: 1530, remainingMinutes: 5970,
  });
});

test('combines exclusive services once and requires matching contract hours and complete records', () => {
  const first = course(8, 30, [60]);
  const second = course(8, 0, [90]);
  first.teachingTime.totalMinutes = 300;
  second.teachingTime.totalMinutes = 180;
  assert.deepEqual(teachingBalance([first, second]), { status: 'ready', signedMinutes: 480, openingMinutes: 30, usedMinutes: 180, remainingMinutes: 300 });
  for (const records of [[], [first], [first, undefined], [{ ...first, signedTeachingHours: null }],
    [first, { ...second, sharedTeachingService: true }], [{ serviceType:'teaching', lessons:[] }],
    [first, { ...second, teachingTime: { totalMinutes:180 } }], [course(1, 0, [75])],
    [course(1, 0, [null])], [{ ...course(1, 0, []), lessons:[{ id:'L', minutes:15 },{ id:'L', minutes:15 }] }]]) {
    assert.equal(teachingBalance(records).status, 'pending');
  }
});

test('both profile routes share the order balance, and closing sync freezes contract and lesson data together', async () => {
  const order = { id:1, orderNo:'TEST', customerId:2, customer:{ name:'测试' }, profileSyncEnabled:true,
    quantity:80, unitPrice:10, product:{ name:'培训', category:'授课' }, profileServices:[{ serviceId:'S', frozen:null }] };
  const applicationOrder = { ...order, id:2, product:{ name:'申请', category:'申请' }, profileServices:[] };
  const row = { service_id:'S', shared:false, feedback:course(80, 3600, [170]) };
  delete row.feedback.signedTeachingHours;
  delete row.feedback.sharedTeachingService;
  let reads = 0;
  const tx = {
    customer:{ findFirst:async () => ({ id:2 }) },
    order:{ findFirst:async () => order, findMany:async () => [order, applicationOrder],
      update:async ({ data }) => Object.assign(order, data) },
    orderProfileService:{ update:async ({ data }) => { order.profileServices[0].frozen = structuredClone(data.frozen); } },
    auditLog:{ create:async () => {} },
    $queryRaw:async parts => {
      if (!parts.join('').includes('sprofile.crm_service_feedback')) return [];
      reads++;
      return [row];
    },
  };
  const api = new OrderProfileService({ $transaction:fn => fn(tx) });
  const user = { id:1, role:'ADMIN' };
  const detail = async () => (await api.get(user, 1)).teachingBalance;
  const original = await detail();
  assert.equal(original.remainingMinutes, 17 * 60);
  const groups = await api.customer(user, 2);
  assert.deepEqual(groups[0].teachingBalance, original);
  assert.equal(groups[1].teachingBalance, undefined);
  row.shared = true;
  assert.equal((await detail()).status, 'pending');
  row.shared = false;
  await api.setEnabled(user, 1, false);
  const readsAtClosure = reads;
  order.quantity = 90;
  row.feedback.teachingTime.totalMinutes = 90 * 60;
  row.feedback.lessons[0].minutes = 120;
  assert.deepEqual(await detail(), original);
  assert.equal(reads, readsAtClosure);
  order.profileServices[0].frozen = { serviceType:'teaching', lessons:[] };
  assert.equal((await detail()).status, 'pending');
  await api.setEnabled(user, 1, true);
  assert.equal((await detail()).remainingMinutes, 28 * 60);
  order.quantity = 1;
  order.unitPrice = null;
  row.feedback = course(1, 0, []);
  assert.equal((await detail()).remainingMinutes, 60);
  await api.setEnabled(user, 1, false);
  order.profileServices[0].frozen.signedTeachingHours = null;
  order.quantity = 9;
  assert.equal((await detail()).remainingMinutes, 60);
  order.profileServices = [];
  const unlinked = await api.get(user, 1);
  assert.equal(unlinked.signedTeachingUnits, 9);
  assert.equal(unlinked.teachingBalance.status, 'pending');
});
