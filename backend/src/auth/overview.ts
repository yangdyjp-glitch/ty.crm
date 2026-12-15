import type { PrismaService } from '../prisma/prisma.service';

const day = (d:Date) => new Date(d.getTime()+9*3600000).toISOString().slice(0,10);
const currency = (c:string) => c==='JPY'?'日元':'人民币';
const money = (price:unknown,c:string) => Number(price).toLocaleString('zh-CN',{maximumFractionDigits:2})+' '+currency(c);
const name = { name:true, customerNo:true, deletedAt:true } as const;
const orderRef = { orderNo:true, deletedAt:true, customer:{select:name} } as const;
const actions:Record<string,string> = {
  ASSIGN_CUSTOMER_SALES:'分配负责销售', JOIN_CUSTOMER_SALES:'加入共同销售',
  UPDATE_ORDER:'更新订单资料', START_SERVICE:'订单开始服务', COMPLETE_SERVICE:'订单完成服务',
  DELETE_UNSETTLED_ORDER:'删除订单', SET_PROFILE_SYNC:'调整学管同步', SYNC_CUSTOMER_CHANNEL:'同步订单渠道',
  LINK_PROFILE_SERVICE:'关联学管服务',
  UPDATE_PAYMENT:'修改待确认收款', DELETE_PAYMENT:'删除待确认收款',
  APPROVE_REFUND:'通过退款审核', REJECT_REFUND:'拒绝退款', DELETE_REFUND:'删除退款申请',
};
const labels:Record<string,string> = {
  name:'客户称呼', realName:'真实姓名', nickname:'昵称', phone:'电话', wechat:'微信', email:'邮箱',
  countryRegion:'国家或地区', educationLevel:'学历', targetStage:'目标阶段', targetStartTime:'目标入学时间',
  sourceCategory:'来源类型', acquisitionChannelId:'获客渠道', channelId:'渠道', channelNameSnapshot:'渠道',
  commissionRateSnapshot:'分成比例', marketOwnerName:'市场负责人', ownerUserId:'负责销售',
  downstreamSalesUserId:'下游销售', assignmentStatus:'分配状态', mainStatus:'客户状态',
  intentionLevel:'意向等级', salesStage:'销售阶段', score:'评分', hasProblem:'问题标记',
  problemNote:'问题说明', problemHandlerId:'问题处理人', latestFollowUpAt:'最近跟进时间',
  nextFollowUpAt:'下次跟进时间', remark:'备注', discoveredAt:'线索日期', salesOwners:'负责销售',
  contractNo:'合同编号', signedAt:'签约日期', unitPrice:'单价', quantity:'数量', originalPrice:'应缴金额',
  discountAmount:'优惠金额', receivableAmount:'应收金额', unpaidAmount:'未收金额',
  amount:'收款金额', method:'收款方式', paidAt:'收款日期',
};
const groupKey=(id:number,who:number|null,at:Date)=>[id,who,+at].join(':');
const fieldLabels=(fields:string[])=>[...new Set(fields.map(f=>labels[f]).filter(Boolean))].join('、');

export async function crmEvents(db:PrismaService,{start,end}:{start:string;end:string}) {
  const span={gte:new Date(start),lt:new Date(end)};
  const within=(t:Date)=>t>=span.gte&&t<span.lt;
  const take=3001;
  const active={deletedAt:null};
  const [users,leads,orders,touches,receipts,refunds,audits,notes,files]=await Promise.all([
    db.user.findMany({select:{id:true,name:true}}),
    db.customer.findMany({where:{...active,createdAt:span},take,orderBy:{createdAt:'desc'},select:{
      ...name,id:true,createdAt:true,discoveredAt:true,enteredById:true,ownerUserId:true,assignmentStatus:true,
      acquisitionChannel:{select:{name:true}},channelNameSnapshot:true,sourceCategory:true,
      salesMembers:{where:{removedAt:null},select:{userId:true}},
    }}),
    db.order.findMany({where:{...active,customer:active,OR:[{createdAt:span},{signedAt:span}]},take,orderBy:{createdAt:'desc'},
      select:{id:true,customer:{select:name},orderNo:true,status:true,currency:true,signedAt:true,signedById:true,product:{select:{name:true}},createdAt:true,receivableAmount:true}}),
    db.followUpLog.findMany({where:{createdAt:span,importedAuthorName:null},take,orderBy:{createdAt:'desc'},
      select:{id:true,customerId:true,customer:{select:name},followUserId:true,content:true,createdAt:true,followedAt:true}}),
    db.payment.findMany({where:{OR:[{createdAt:span},{confirmedAt:span}]},take,orderBy:{createdAt:'desc'},
      select:{id:true,orderId:true,order:{select:{...orderRef,createdAt:true,signedById:true}},paymentNo:true,amount:true,currency:true,
        createdAt:true,confirmedAt:true,createdById:true,confirmedById:true,confirmStatus:true,remark:true,deletedAt:true}}),
    db.refund.findMany({where:{OR:[{createdAt:span},{completedAt:span}]},take,orderBy:{createdAt:'desc'},
      select:{id:true,order:{select:orderRef},refundNo:true,nominalAmount:true,cashAmount:true,currency:true,createdAt:true,completedAt:true,appliedById:true,reviewedById:true,deletedAt:true}}),
    // Creations, follow-ups and notes have their own immutable records. Avoid
    // double counting their audit entries or fetching raw before/after values.
    db.auditLog.findMany({where:{createdAt:span,OR:[
      {relatedType:'Customer',action:{notIn:['CREATE_CUSTOMER','CREATE_DISTINCT_CUSTOMER','ADD_FOLLOW_UP']}},
      {relatedType:'Order',action:{notIn:['ADD_ORDER_NOTE','CREATE_ORDER']}},
      {relatedType:'Refund',action:'PAY_REFUND'},
    ]},take,orderBy:[{createdAt:'desc'},{id:'desc'}],
      select:{id:true,relatedType:true,action:true,fieldName:true,relatedId:true,operatorId:true,createdAt:true,reason:true}}),
    db.orderNote.findMany({where:{createdAt:span},take,orderBy:{createdAt:'desc'},
      select:{id:true,order:{select:orderRef},authorId:true,createdAt:true,imageType:true,_count:{select:{screenshots:true}}}}),
    db.attachment.findMany({where:{createdAt:span,relatedType:{in:['Customer','Order']}},take,orderBy:{createdAt:'desc'},
      select:{id:true,relatedType:true,relatedId:true,uploadedById:true,createdAt:true}}),
  ]);
  const names=new Map(users.map(u=>[u.id,u.name]));
  const actor=(id:number|null)=>id&&names.get(id)||'未记录';
  const events:Record<string,unknown>[]=[];
  type Subject={name:string;customerNo:string};
  function add(k:string,id:number,at:Date,who:number|string|null,c:Subject,action:string,info:string,extra:Record<string,unknown>={}){
    events.push({id:k+':'+id,k,at,who:typeof who==='string'?who:actor(who),subject:c.name||c.customerNo,action,info,...extra});
  }
  type OrderRef={orderNo:string;customer:Subject};
  function changed(k:string,id:number,at:Date,who:number|string|null,target:Subject|OrderRef,action:string,
    detail='',fields:string[][]=[],note?:string){
    const isOrder='orderNo' in target;
    const c=isOrder?target.customer:target;
    const ref=isOrder?target.orderNo:c.customerNo;
    const info=[ref,detail].filter(Boolean).join(' · ');
    add(k,id,at,who,c,action,info,{
      change:isOrder?'orderChange':'leadChange',
      alert:[action+' · '+(c.name||c.customerNo),info],
      fields:[...(isOrder?[['订单编号',ref]]:[]),['客户编号',c.customerNo],...fields],
      note,
    });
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
  // saveWithAudit stamps all fields in one edit with the same operation time.
  // A follow-up passes its own timestamp so its automatic changes stay together.
  const edits=new Map<string,string[]>();
  const changes=audits.filter(a=>a.relatedId&&a.action!=='IMPORT_MARKET_LEAD'&&a.relatedType!=='Refund');
  for(const a of changes){
    if(a.action!=='UPDATE_CUSTOMER'||!a.fieldName)continue;
    const key=groupKey(a.relatedId!,a.operatorId,a.createdAt);
    if(!edits.has(key))edits.set(key,[]);
    edits.get(key)!.push(a.fieldName);
  }
  const mergedEdits=new Set<string>();
  for(const r of touches){
    const key=groupKey(r.customerId,r.followUserId,r.createdAt);
    mergedEdits.add(key);
    const fields=[['跟进日期',day(r.followedAt||r.createdAt)]];
    const updated=fieldLabels(edits.get(key)||[]);
    if(updated)fields.push(['同步更新',updated]);
    const content=r.customer.deletedAt?'':r.content;
    changed('touch',r.id,r.createdAt,r.followUserId,r.customer,'客户跟进',content.slice(0,64),fields,content.slice(0,400));
  }
  for(const n of notes){
    const count=n._count.screenshots||(n.imageType?1:0);
    changed('orderNote',n.id,n.createdAt,n.authorId,n.order,count?'订单新增截图':'新增订单备注',
      count?count+' 张截图':'文字备注',count?[['截图数量',count+' 张']]:[]);
  }
  const stampedPlans=new Set(receipts.filter(r=>+r.createdAt===+r.order.createdAt).map(r=>r.orderId));
  for(const r of receipts){
    const text=r.deletedAt||r.order.deletedAt||r.order.customer.deletedAt?'已删除':money(r.amount,r.currency);
    const fields=[['收款编号',r.paymentNo]];
    if(within(r.createdAt)){
      // The initial payment plan is part of signing. Keep its activity row
      // without raising another change reminder for each instalment.
      const lag=+r.createdAt-+r.order.createdAt;
      // Older plans were written milliseconds after signing with fixed labels.
      const legacyPlan=!stampedPlans.has(r.orderId)&&lag>0&&lag<1000&&r.createdById===r.order.signedById
        &&(r.remark==='首款'||r.remark==='尾款');
      if(lag===0||legacyPlan){
        add('payment',r.id,r.createdAt,r.createdById,r.order.customer,'登记收款',text,{fields:[['订单编号',r.order.orderNo],...fields]});
      }else changed('payment',r.id,r.createdAt,r.createdById,r.order,'登记收款',text,fields);
    }
    if(r.confirmedAt&&within(r.confirmedAt))changed('receipt',r.id,r.confirmedAt,r.confirmedById,r.order,
      r.confirmStatus==='CONFIRMED'?'确认收款':'核对收款',text,fields);
  }
  const paidBy=new Map(audits.filter(a=>a.action==='PAY_REFUND').map(a=>[a.relatedId,a.operatorId]));
  for(const r of refunds){
    const fields=[['退款编号',r.refundNo]];
    const removed=r.deletedAt||r.order.deletedAt||r.order.customer.deletedAt;
    if(within(r.createdAt))changed('refund',r.id,r.createdAt,r.appliedById,r.order,'申请退款',removed?'已删除':money(r.nominalAmount,r.currency),fields);
    if(r.completedAt&&within(r.completedAt))changed('refunded',r.id,r.completedAt,paidBy.get(r.id)??r.reviewedById,r.order,
      '完成退款',removed?'已删除':'实际退款 '+money(r.cashAmount,r.currency),fields);
  }
  // Look up only the referenced entities, including ones removed later.
  const ids=(type:string)=>[...new Set([...changes,...files].filter(a=>a.relatedType===type).map(a=>a.relatedId!))];
  const customerIds=ids('Customer'), orderIds=ids('Order');
  const [customers,relatedOrders]=await Promise.all([
    customerIds.length?db.customer.findMany({where:{id:{in:customerIds}},select:{...name,id:true}}):[],
    orderIds.length?db.order.findMany({where:{id:{in:orderIds}},select:{...orderRef,id:true}}):[],
  ]);
  const byCustomer=new Map<number,Subject>(customers.map(c=>[c.id,c] as const));
  const byOrder=new Map<number,OrderRef>(relatedOrders.map(o=>[o.id,o] as const));
  for(const f of files){
    const order=f.relatedType==='Order';
    const target=order?byOrder.get(f.relatedId):byCustomer.get(f.relatedId);
    if(target)changed('attachment',f.id,f.createdAt,f.uploadedById,target,order?'新增订单附件':'新增线索附件');
  }
  for(const a of changes){
    const target=a.relatedType==='Order'?byOrder.get(a.relatedId!):byCustomer.get(a.relatedId!);
    if(!target)continue;
    let fields=a.fieldName?.split(',')||[];
    let action=actions[a.action]||('orderNo' in target?'更新订单资料':'更新客户资料');
    if(a.action==='UPDATE_CUSTOMER'){
      const key=groupKey(a.relatedId!,a.operatorId,a.createdAt);
      if(mergedEdits.has(key))continue;
      fields=edits.get(key)||fields;
      mergedEdits.add(key);
      if(fields.includes('deletedAt'))action='删除线索';
      else if(fields.includes('mainStatus'))action='更新线索状态';
      else if(fields.includes('downstreamSalesUserId'))action='分配下游销售';
    }
    const detail=fieldLabels(fields);
    // The cross-module link function stores the initiating user's name in reason.
    const who=a.action==='LINK_PROFILE_SERVICE'&&a.reason?a.reason:a.operatorId;
    changed('update',a.id,a.createdAt,who,target,action,detail,detail?[['变更字段',detail]]:[]);
  }
  return {events,partial:[leads,orders,touches,receipts,refunds,audits,notes,files].some(rows=>rows.length>=take)};
}
