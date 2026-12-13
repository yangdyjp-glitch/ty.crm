const {test}=require('node:test')
const assert=require('node:assert/strict')
const {crmEvents}=require('../dist/auth/overview')
test('keep creation and signing dates separate, exclude cancelled orders and historical imports',async()=>{
 const start='2026-12-12T15:00:00Z',end='2026-12-13T15:00:00Z'
 const createdAt=new Date(start),signedAt=new Date('2026-12-12T08:00:00Z')
 const customer={name:'A',id:1,createdAt,discoveredAt:signedAt,salesMembers:[],assignmentStatus:'UNASSIGNED',sourceCategory:'SELF'}
 const order={customer,createdAt,signedAt,currency:'JPY',product:{name:'P'},id:1,receivableAmount:'1300'}
 const model=(...v)=>({findMany:async()=>v})
 const db={user:model(),customer:model(customer,{...customer,id:2}),auditLog:model({action:'IMPORT_MARKET_LEAD',relatedId:1}),order:model(order,{...order,id:2,status:'CANCELLED'}),payment:model(),refund:model(),followUpLog:model()}
 const {events}=await crmEvents(db,{start,end})
 assert.deepEqual(events.map(e=>e.k),['import','lead','sign','voidOrder'])
 assert.equal(events.filter(e=>e.alert).length,1)
 assert.equal(events[2].action,'补录订单')
 assert.equal(events[2].signed,signedAt)
 assert.equal(events[3].signed,null)
})
