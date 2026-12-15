const {test}=require('node:test')
const assert=require('node:assert/strict')
const {crmEvents}=require('../dist/auth/overview')
test('keep creation and signing dates separate, exclude cancelled orders and historical imports',async()=>{
 const start='2026-12-12T15:00:00Z',end='2026-12-13T15:00:00Z'
 const createdAt=new Date(start),signedAt=new Date('2026-12-12T08:00:00Z')
 const customer={name:'A',id:1,createdAt,discoveredAt:signedAt,salesMembers:[],assignmentStatus:'UNASSIGNED',sourceCategory:'SELF'}
 const order={customer,createdAt,signedAt,currency:'JPY',product:{name:'P'},id:1,receivableAmount:'1300'}
 const model=(...v)=>({findMany:async()=>v})
 const db={user:model(),customer:model(customer,{...customer,id:2}),auditLog:model({action:'IMPORT_MARKET_LEAD',relatedId:1}),order:model(order,{...order,id:2,status:'CANCELLED'}),payment:model(),refund:model(),followUpLog:model(),orderNote:model(),attachment:model()}
 const {events}=await crmEvents(db,{start,end})
 assert.deepEqual(events.map(e=>e.k),['import','lead','sign','voidOrder'])
 assert.equal(events.filter(e=>e.alert).length,1)
 assert.equal(events[2].action,'补录订单')
 assert.equal(events[2].signed,signedAt)
 assert.equal(events[3].signed,null)
})

test('order notes on older orders use the Tokyo operation day and only read screenshot counts',async()=>{
 const start='2026-12-15T15:00:00.000Z',end='2026-12-16T15:00:00.000Z'
 const order={orderNo:'DD001',customer:{customerNo:'KH001',name:'演示客户'}}
 const model=(...rows)=>({findMany:async()=>rows})
 const db={user:model({id:11,name:'演示员工'}),customer:model(),order:model(),payment:model(),refund:model(),followUpLog:model(),attachment:model(),
  auditLog:{findMany:async({where,select})=>{
   const orderLogs=where.OR.find(q=>q.relatedType==='Order')
   assert.ok(orderLogs.action.notIn.includes('ADD_ORDER_NOTE'))
   assert.ok(!select.newValue&&!select.oldValue)
   return []
  }},
  orderNote:{findMany:async({where,select})=>{
   assert.deepEqual(where,{createdAt:{gte:new Date(start),lt:new Date(end)}})
   assert.equal(select._count.select.screenshots,true)
   assert.ok(!select.screenshot&&!select.screenshots&&!select.body)
   return [3,1,0].map((n,i)=>({id:i+1,order,createdAt:new Date(start),authorId:11,
    imageType:n===1?'image/png':null,_count:{screenshots:n===3?3:0}}))
  }}}
 const {events}=await crmEvents(db,{start,end})
 assert.equal(events.length,3)
 assert.deepEqual(events.map(e=>e.info),['DD001 · 3 张截图','DD001 · 1 张截图','DD001 · 文字备注'])
 assert.ok(events.every(e=>e.who==='演示员工'&&e.change==='orderChange'&&e.alert&&e.k!=='sign'))
})
