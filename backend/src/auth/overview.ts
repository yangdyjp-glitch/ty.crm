import type { PrismaService } from '../prisma/prisma.service';

const day = (d:Date) => new Date(d.getTime()+9*3600000).toISOString().slice(0,10);
const currency = (c:string) => c==='JPY'?'日元':'人民币';
const money = (price:unknown,c:string) => Number(price).toLocaleString('zh-CN',{maximumFractionDigits:2})+' '+currency(c);
const name = { name:true, customerNo:true } as const;

export async function crmEvents(db:PrismaService,{start,end}:{start:string;end:string}) {
  const span={gte:new Date(start),lt:new Date(end)};
  const within=(t:Date)=>t>=span.gte&&t<span.lt;
  const take=3001;
  const active={deletedAt:null};
  const [users,leads,orders,touches,receipts,refunds,audits]=await Promise.all([
    db.user.findMany({select:{id:true,name:true}}),
    db.customer.findMany({where:{...active,createdAt:span},take,orderBy:{createdAt:'desc'},select:{
      ...name,id:true,createdAt:true,discoveredAt:true,enteredById:true,ownerUserId:true,assignmentStatus:true,
      acquisitionChannel:{select:{name:true}},channelNameSnapshot:true,sourceCategory:true,
      salesMembers:{where:{removedAt:null},select:{userId:true}},
    }}),
    db.order.findMany({where:{...active,customer:active,OR:[{createdAt:span},{signedAt:span}]},take,orderBy:{createdAt:'desc'},
      select:{id:true,customer:{select:name},orderNo:true,status:true,currency:true,signedAt:true,signedById:true,product:{select:{name:true}},createdAt:true,receivableAmount:true}}),
    db.followUpLog.findMany({where:{customer:active,createdAt:span,importedAuthorName:null},take,orderBy:{createdAt:'desc'},
      select:{id:true,customer:{select:name},followUserId:true,content:true,createdAt:true,followedAt:true}}),
    db.payment.findMany({where:{...active,customer:active,order:active,OR:[{createdAt:span},{confirmedAt:span}]},take,orderBy:{createdAt:'desc'},
      select:{id:true,customer:{select:name},amount:true,currency:true,createdAt:true,confirmedAt:true,createdById:true,confirmedById:true,confirmStatus:true}}),
    db.refund.findMany({where:{...active,customer:active,order:active,OR:[{createdAt:span},{completedAt:span}]},take,orderBy:{createdAt:'desc'},
      select:{id:true,customer:{select:name},nominalAmount:true,cashAmount:true,currency:true,createdAt:true,completedAt:true,appliedById:true,reviewedById:true}}),
    db.auditLog.findMany({where:{createdAt:span,relatedType:'Customer',action:{in:['IMPORT_MARKET_LEAD','ASSIGN_CUSTOMER_SALES','UPDATE_CUSTOMER']}},take,orderBy:{createdAt:'desc'},
      select:{id:true,action:true,relatedId:true,operatorId:true,createdAt:true}}),
  ]);
  const names=new Map(users.map(u=>[u.id,u.name]));
  const actor=(id:number|null)=>id&&names.get(id)||'未记录';
  const events:Record<string,unknown>[]=[];
  type Subject={name:string;customerNo:string};
  function add(k:string,id:number,at:Date,who:number|null,c:Subject,action:string,info:string,extra:Record<string,unknown>={}){
    events.push({id:k+':'+id,k,at,who:actor(who),subject:c.name||c.customerNo,action,info,...extra});
  }
  const imported=new Set(audits.filter(a=>a.action==='IMPORT_MARKET_LEAD').map(a=>a.relatedId));
  for(const c of leads){
    const owners=c.salesMembers.map(m=>actor(m.userId)).join('、')||(c.ownerUserId?actor(c.ownerUserId):'');
    const unassigned=!owners&&c.assignmentStatus==='UNASSIGNED';
    const source=c.acquisitionChannel?.name||c.channelNameSnapshot||({SELF:'自主获客',INDIVIDUAL_THIRD_PARTY:'个人渠道',ENTERPRISE_THIRD_PARTY:'企业渠道'}[c.sourceCategory]);
    const historical=imported.has(c.id)&&(!c.discoveredAt||day(c.discoveredAt)!==day(c.createdAt));
    add(historical?'import':'lead',c.id,c.createdAt,c.enteredById,c,historical?'导入历史线索':'新增线索',
      source+' · '+(owners||'待分配'),{fields:[['客户编号',c.customerNo],['线索来源',source],['负责销售',owners||'未分配']],
        ...(unassigned&&!historical?{alert:['新线索尚未分配',c.name+' · '+source],note:'线索尚未分配负责销售。'}:{})});
  }
  for(const o of orders){
    const valid=o.status!=='CANCELLED'&&o.status!=='REFUNDED';
    const back=day(o.signedAt)<day(o.createdAt);
    const text=money(o.receivableAmount,o.currency);
    add(valid?'sign':'voidOrder',o.id,o.createdAt,o.signedById,o.customer,
      !valid?(o.status==='REFUNDED'?'登记订单（已退款）':'登记订单（已取消）'):back?'补录订单':day(o.signedAt)>day(o.createdAt)?'预录订单':'新签订单',
      o.product.name+' · '+(back?day(o.signedAt)+' 签约':text),{
        signed:valid?o.signedAt:null,currency:currency(o.currency),price:Number(o.receivableAmount),
        fields:[['订单编号',o.orderNo],['签约项目',o.product.name],['签约日期',day(o.signedAt)],['合同应收',text]],
        note:valid?'按实际签约日统计，合同应收和实收分开计算。':'取消或退款订单不计入新签。',
      });
  }
  for(const r of touches)add('touch',r.id,r.createdAt,r.followUserId,r.customer,'客户跟进',r.content.slice(0,64),
    {note:r.content.slice(0,400),fields:[['跟进日期',day(r.followedAt||r.createdAt)]]});
  for(const r of receipts){
    const text=money(r.amount,r.currency);
    if(within(r.createdAt))add('payment',r.id,r.createdAt,r.createdById,r.customer,'登记收款',text);
    if(r.confirmedAt&&within(r.confirmedAt))add('receipt',r.id,r.confirmedAt,r.confirmedById,r.customer,r.confirmStatus==='CONFIRMED'?'确认收款':'核对收款',text);
  }
  for(const r of refunds){
    if(within(r.createdAt))add('refund',r.id,r.createdAt,r.appliedById,r.customer,'申请退款',money(r.nominalAmount,r.currency));
    if(r.completedAt&&within(r.completedAt))add('refunded',r.id,r.completedAt,r.reviewedById,r.customer,'完成退款','实际退款 '+money(r.cashAmount,r.currency));
  }
  const updates=audits.filter(a=>a.relatedId&&a.action!=='IMPORT_MARKET_LEAD');
  if(updates.length){
    const customers=await db.customer.findMany({where:{...active,id:{in:[...new Set(updates.map(a=>a.relatedId!))]}},select:{...name,id:true}});
    const lookup=new Map(customers.map(c=>[c.id,c]));
    for(const a of updates){
      const c=lookup.get(a.relatedId!);
      if(c)add('update',a.id,a.createdAt,a.operatorId,c,a.action==='ASSIGN_CUSTOMER_SALES'?'分配负责销售':'更新客户资料',c.customerNo);
    }
  }
  return {events,partial:[leads,orders,touches,receipts,refunds,audits].some(rows=>rows.length>=take)};
}
