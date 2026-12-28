// Run after npm run build. Only touches a new, loopback-only temporary PostgreSQL cluster.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const scratch = await mkdtemp(join(tmpdir(), 'crm-directory-'));
const data = join(scratch,'pg'), pwfile = join(scratch,'pw');
const password = randomBytes(24).toString('hex');
await writeFile(pwfile,password,{mode:0o600});
const listener = createServer();
await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
const port=String(listener.address().port);
await new Promise(resolve=>listener.close(resolve));
const url='postgresql://directorytest:'+password+'@127.0.0.1:'+port+'/postgres?schema=crm';
process.env.DATABASE_URL=process.env.DIRECT_URL=url;
function run(cmd,args) {
  const r=spawnSync(cmd,args,{stdio:'inherit',windowsHide:true,env:{...process.env,PGPASSWORD:password,PGCLIENTENCODING:'UTF8'}});
  if(r.error || r.status!==0) throw r.error||Error(cmd+' failed');
}
let db,running=false;
try {
  run('initdb',['-D',data,'-U','directorytest','-A','scram-sha-256','-E','UTF8','--no-locale','--no-sync','--pwfile='+pwfile]);
  run('pg_ctl',['-D',data,'-l',join(scratch,'local.log'),'-o','-h 127.0.0.1 -p '+port,'-w','start']);
  running=true;
  run(process.execPath,[require.resolve('../node_modules/prisma/build/index.js'),'db','push','--skip-generate']);
  const {PrismaClient}=require('@prisma/client'),Excel=require('exceljs');
  const {CustomersService}=require('../dist/customers/customers.service.js');
  const {NotificationsService}=require('../dist/notifications/notifications.service.js');
  db=new PrismaClient({datasourceUrl:url});
  const svc=new CustomersService(db),admin={id:1,role:'ADMIN'},seller={id:2,role:'SALES'};
  await db.user.createMany({data:[1,2,3].map(id=>({id,name:'销售'+id,username:'user'+id,role:id===1?'ADMIN':'SALES',passwordHash:'fixture'}))});
  await db.acquisitionChannel.create({data:{id:1,name:'演示'}})
  for (const n of [1000,10000]) {
    const start=n===1000?1:1001;
    await db.$executeRaw`INSERT INTO "Customer" (id,"customerNo",name,"enteredById","sourceCategory","acquisitionChannelId","updatedAt","intentionLevel")
      SELECT i,'KH'||lpad(i::text,6,'0'),'演示'||i,1,'SELF',1,now(),CASE WHEN i%5=0 THEN 'A'::"IntentionLevel" END FROM generate_series(${start}::int,${n}::int) i`;
    await db.$executeRaw`INSERT INTO "CustomerSales" ("customerId","userId") SELECT id,u FROM "Customer",generate_series(2,3) u WHERE id>=${start} AND id%u=0`;
    const first=await svc.list(admin,{pageSize:'60',facets:'1'});
    assert.equal(first.items.length,60);assert.equal(first.total,n);assert.equal(first.facets.counts.NEW_LEAD,n);
    assert.equal(first.facets.owners.length,3);
    const last=await svc.list(admin,{search:'KH000001'});assert.equal(last.items.length,1);assert.equal(last.items[0].id,1);
    assert.equal((await svc.list(seller,{search:'KH000001'})).total,0);
    assert.equal((await svc.list(seller,{sales:'3'})).total,Math.floor(n/6));
    assert.equal((await svc.list(admin,{sales:'__UNASSIGNED__',intentions:'__EMPTY__'})).items.every(r=>!r.salesOwners.length&&!r.intentionLevel),true);
    const filters={search:'演示',sources:'SELF:0:1',statuses:'NEW_LEAD',intentions:'A',sales:'2'};
    let afterId,ids=[];
    do {
      const r=await svc.list(admin,{...filters,pageSize:'60',afterId});
      ids.push(...r.items.map(c=>c.customerNo));afterId=r.hasMore?String(r.items.at(-1).id):undefined;
    } while(afterId);
    assert.equal(ids.length,n/10);assert.equal(new Set(ids).size,ids.length);
    assert.equal((await svc.countForExport(admin,filters)).total,ids.length);
    const excel=new Excel.Workbook();
    await excel.xlsx.load(await svc.exportExcel(admin,{...filters,expectedCount:String(ids.length)}));
    assert.deepEqual(excel.worksheets[0].getColumn(1).values.slice(2),ids);
    await assert.rejects(svc.exportExcel(admin,{...filters,expectedCount:'0'}),/数量已变化/);
    console.log({customers:n,first:first.items.length,bytes:Buffer.byteLength(JSON.stringify(first)),filteredAndExported:ids.length});
  }
  const notifications=new NotificationsService(db);
  await notifications.create({userId:2,type:'example',title:'已移除的客户',relatedType:'Customer',relatedId:1});
  const [redacted]=await notifications.listForUser(seller,false);
  assert(redacted.unavailable && !redacted.relatedId && redacted.title!=='已移除的客户');
  const psql=['-X','-h','127.0.0.1','-p',port,'-U','directorytest','-d','postgres','-v','ON_ERROR_STOP=1'];
  run('psql',[...psql,'-c','CREATE SCHEMA sprofile; CREATE TABLE sprofile.crm_service_directory(service_id text,student_name text,service_type text); CREATE TABLE sprofile.crm_service_feedback(service_id text,feedback jsonb); SET search_path=crm;','-f','scripts/profile-orders.sql']);
  const product=await db.product.create({data:{name:'渠道测试',standardPrice:1}});
  const order=await db.order.create({data:{orderNo:'TEST',customerId:1,productId:product.id,currency:'JPY',
    signedAt:new Date(),profileSyncEnabled:true,originalPrice:1,receivableAmount:1,unpaidAmount:1,fundSettlementMode:'COMPANY_DIRECT'}});
  const read=async()=> (await db.$queryRaw`SELECT channel,channel_no,acquisition_id,channel_issue FROM crm.profile_sync_orders`)[0];
  const hints=async()=> (await db.$queryRaw`SELECT service_hints FROM crm.profile_sync_orders`)[0]?.service_hints;
  await db.product.update({where:{id:product.id},data:{category:'授课'}});
  await db.order.update({where:{id:order.id},data:{quantity:125,remark:'收款已确认，发票请寄给财务'}});
  assert.deepEqual(await hints(),[]);
  const addNote=body=>db.orderNote.create({data:{orderId:order.id,authorId:1,requestId:crypto.randomUUID(),body}});
  const gift='签约 120 课时，赠送 5 课时，合计可授 125 课时';
  await addNote(gift+'。内部折扣及联系方式不得同步');
  await addNote(gift+'。');
  assert.deepEqual(await hints(),[gift]);
  await addNote('赠送5课时已取消，需重新排课。');
  assert.deepEqual((await hints()).sort(),['请核对赠课安排','请核对授课安排'].sort());
  await addNote('签约人是家长，实际授课的学生是甲和乙，共享80课时。');
  assert.ok((await hints()).includes('请核对实际学员及课时分配'));
  const badTotal=await db.$queryRaw`SELECT crm.profile_note_hints('签约120课时，赠送5课时，合计可授130课时','授课',120) AS hints`;
  assert.deepEqual(badTotal[0].hints,['请核对赠课安排']);
  await db.order.update({where:{id:order.id},data:{profileSyncEnabled:false}});
  assert.equal(await hints(),undefined);
  await db.product.update({where:{id:product.id},data:{category:'申请'}});
  await db.order.update({where:{id:order.id},data:{profileSyncEnabled:true,remark:'出愿时间变更。电话 13800000000'}});
  assert.deepEqual(await hints(),['请核对申请要求及时间安排']);
  await db.customer.update({where:{id:1},data:{channelNameSnapshot:'旧机构'}});
  assert.deepEqual(await read(),{channel:'演示',channel_no:null,acquisition_id:'1',channel_issue:null});
  await db.acquisitionChannel.update({where:{id:1},data:{active:false}});
  assert.match((await read()).channel_issue,/停用/);
  const partner=await db.channel.create({data:{channelNo:'QDTEST',name:'外部',channelType:'ENTERPRISE'}});
  await db.customer.update({where:{id:1},data:{channelId:partner.id,sourceCategory:'ENTERPRISE_THIRD_PARTY',acquisitionChannelId:null}});
  assert.deepEqual(await read(),{channel:'外部',channel_no:'QDTEST',acquisition_id:null,channel_issue:null});
  await db.channel.update({where:{id:partner.id},data:{cooperationStatus:'PAUSED'}});
  assert.equal((await read()).channel_no,null);
  assert.match((await read()).channel_issue,/停用/);
  await db.order.update({where:{id:order.id},data:{refundAmount:1}});
  assert.match((await read()).channel_issue,/退款/);
} finally {
  await db?.$disconnect();
  if (running) run('pg_ctl',['-D',data,'-m','fast','-w','stop']);
  await rm(scratch,{recursive:true,force:true});
}
