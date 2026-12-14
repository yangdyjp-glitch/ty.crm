import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../auth/current-user.decorator';
import { customerScopeWhere } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import { isFeedbackObject, teachingBalance } from './teaching-balance';

type Tx = Prisma.TransactionClient;
const profileSelect = {
  id: true, status:true, updatedAt:true, customerId: true, orderNo: true, profileSyncEnabled: true, signedCustomerName: true, quantity: true,
  customer: { select: { name: true, realName: true } },
  product: { select: { name: true, category: true } },
  profileServices: { orderBy: { linkedAt: 'asc' as const }, select: { serviceId: true, frozen: true } },
} satisfies Prisma.OrderSelect;
type Order = Prisma.OrderGetPayload<{select: typeof profileSelect}>;
type LiveFeedback = { service_id: string; feedback: Prisma.JsonObject; shared: boolean };
type Candidate = { serviceId: string; studentId: string; studentName: string; project: string; phase: string; channel: string; firstMonth: string; goal:string; teacherName:string; linkedCount:number };
const closed = (o:Order) => o.status==='REFUNDED' || o.status==='CANCELLED';
function revision(o:Order,c:Candidate) {
  return JSON.stringify([o.updatedAt,o.orderNo,o.product.name,o.quantity,o.signedCustomerName,
    o.profileServices.map(p=>p.serviceId),c.serviceId,c.studentName,c.phase,c.project,c.goal,c.channel,c.teacherName,c.linkedCount]);
}

@Injectable()
export class OrderProfileService {
  constructor(private prisma: PrismaService) {}

  private async order(tx: Tx, user: AuthUser, id: number) {
    const order = await tx.order.findFirst({
      where: { id, deletedAt: null, customer: { deletedAt: null, ...customerScopeWhere(user) } }, select: profileSelect,
    });
    if (!order) throw new NotFoundException('订单不存在');
    return order;
  }

  private async lock(tx: Tx, user: AuthUser, id: number) {
    await this.order(tx, user, id);
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id} FOR UPDATE`;
    return this.order(tx, user, id);
  }

  private async live(tx: Tx, ids: string[]) {
    if (!ids.length) return new Map<string, LiveFeedback>();
    const rows = await tx.$queryRaw<LiveFeedback[]>`
      SELECT f.service_id, f.feedback, EXISTS (
        SELECT 1 FROM "OrderProfileService" l JOIN "Order" o ON o.id = l."orderId"
        WHERE l."serviceId" = f.service_id AND o."deletedAt" IS NULL OFFSET 1
      ) AS shared
      FROM sprofile.crm_service_feedback f WHERE f.service_id IN (${Prisma.join(ids)})`;
    return new Map(rows.map(r => [r.service_id, r]));
  }

  private feedback(o: Order, link: Order['profileServices'][number], live: Map<string, LiveFeedback>) {
    if (!o.profileSyncEnabled) {
      if (!isFeedbackObject(link.frozen)) return undefined;
      // Earlier snapshots stored null specifically for a one-unit teaching order without a unit price.
      if (link.frozen.serviceType === 'teaching' && link.frozen.signedTeachingHours === null)
        return { ...link.frozen, signedTeachingHours: 1 };
      return link.frozen;
    }
    const row = live.get(link.serviceId);
    if (row?.feedback.serviceType !== 'teaching') return row?.feedback;
    // Capture order-side evidence too, so disabling sync freezes the balance with the lessons.
    return { ...row.feedback, sharedTeachingService: row.shared,
      signedTeachingHours: o.quantity };
  }

  private summaries(orders: Order[], live: Map<string, LiveFeedback>) {
    return orders.map(o => {
      const services = o.profileServices.map(link => this.feedback(o, link, live));
      const teaching = o.product.category === '授课';
      const signed = o.profileSyncEnabled || !services.length ? o.quantity : services.find(s => typeof s?.signedTeachingHours === 'number')?.signedTeachingHours;
      return { orderId: o.id, orderNo: o.orderNo, product: o.product.name, enabled: o.profileSyncEnabled,
        orderStatus:o.status, linkedCount:o.profileServices.length,
        services: services.filter(isFeedbackObject),
        signedTeachingUnits: teaching && typeof signed === 'number' ? signed : undefined,
        teachingBalance: teaching ? teachingBalance(services) : undefined };
    });
  }

  private async candidates(tx: Tx, o: Order) {
    const name = o.signedCustomerName || o.customer.realName || o.customer.name;
    const kind = o.product.category === '申请' ? 'application' : o.product.category === '授课' ? 'teaching' : '';
    return tx.$queryRaw<Candidate[]>`
      SELECT service_id AS "serviceId",student_id AS "studentId",student_name AS "studentName",project,phase,channel,first_month AS "firstMonth",
        to_jsonb(d)->>'teacher_name' AS "teacherName",to_jsonb(d)->>'goal' AS goal,
        (SELECT count(*)::int FROM "OrderProfileService" l JOIN "Order" ord ON ord.id=l."orderId"
          WHERE l."serviceId"=d.service_id AND ord."deletedAt" IS NULL AND ord."profileSyncEnabled") AS "linkedCount"
      FROM sprofile.crm_service_directory d WHERE crm.profile_name(d.student_name)=crm.profile_name(${name})
        AND (${kind}='' OR d.service_type=${kind}) ORDER BY student_name,project,service_id`;
  }

  get(user: AuthUser, id: number) {
    return this.prisma.$transaction(async tx => {
      const o = await this.order(tx, user, id);
      const live = await this.live(tx, o.profileSyncEnabled ? o.profileServices.map(x => x.serviceId) : []);
      const matchingOrders = o.profileSyncEnabled ? await tx.$queryRaw<{id:number;orderNo:string;product:string;channel:string;signedDay:string}[]>`
        SELECT sibling.id, s.order_no AS "orderNo", s.product, s.channel, s.signed_day AS "signedDay" FROM crm.profile_sync_orders s
        JOIN "Order" sibling ON sibling."orderNo"=s.order_no
        WHERE sibling."customerId"=${o.customerId} AND sibling.status NOT IN ('CANCELLED','REFUNDED')
          AND crm.profile_name(s.student_name)=crm.profile_name(${o.signedCustomerName || o.customer.realName || o.customer.name})
          AND (s.category=${o.product.category || ''} OR s.category NOT IN ('申请','授课') OR ${o.product.category || ''} NOT IN ('申请','授课'))
        ORDER BY s.order_no` : [];
      return { ...this.summaries([o], live)[0], signedName: o.signedCustomerName || o.customer.realName || o.customer.name,
        signing: matchingOrders.find(row => row.id === id), relatedOrders: matchingOrders.filter(row => row.id !== id),
        candidates: o.profileSyncEnabled && !closed(o) ?
          (await this.candidates(tx,o)).map(c=>({...c,revision:revision(o,c)})) : [] };
    }, { isolationLevel: 'RepeatableRead' });
  }

  customer(user: AuthUser, id: number) {
    return this.prisma.$transaction(async tx => {
      const c = await tx.customer.findFirst({ where: { id, deletedAt: null, ...customerScopeWhere(user) }, select: { id: true } });
      if (!c) throw new NotFoundException('客户不存在');
      const orders = await tx.order.findMany({ where: { customerId: id, deletedAt: null,
        OR: [{ profileSyncEnabled: true }, { profileServices: { some: {} } }, { product: { category: '授课' } }] },
        select: profileSelect, orderBy: { signedAt: 'desc' } });
      const live = await this.live(tx, orders.filter(o => o.profileSyncEnabled).flatMap(o => o.profileServices.map(l => l.serviceId)));
      return this.summaries(orders, live);
    }, { isolationLevel: 'RepeatableRead' });
  }

  setEnabled(user: AuthUser, id: number, enabled: boolean) {
    return this.prisma.$transaction(async tx => {
      const o = await this.lock(tx, user, id);
      if (enabled && closed(o)) throw new BadRequestException('退款或取消的订单不可开启同步');
      if (o.profileSyncEnabled === enabled) return { enabled };
      if (!enabled) {
        const snapshots = await this.live(tx, o.profileServices.map(l => l.serviceId));
        for (const link of o.profileServices) {
          const feedback = this.feedback(o, link, snapshots);
          if (!feedback) throw new BadRequestException('关联服务读取失败，请刷新后重试');
          await tx.orderProfileService.update({ where: { orderId_serviceId: { orderId: id, serviceId: link.serviceId } },
            data: { frozen: feedback as Prisma.InputJsonObject } });
        }
      }
      await tx.order.update({ where: { id }, data: { profileSyncEnabled: enabled } });
      await tx.auditLog.create({ data: { operatorId: user.id, relatedType: 'Order', relatedId: id,
        action: 'SET_PROFILE_SYNC', oldValue: String(o.profileSyncEnabled), newValue: String(enabled) } });
      return { enabled };
    });
  }

  link(user: AuthUser, id: number, serviceId: string, otherOrderIds: number[] = [], expected?: string) {
    return this.prisma.$transaction(async tx => {
      const main = await this.order(tx, user, id);
      const confirmed:Order[]=[];
      for (const orderId of [...new Set([id, ...otherOrderIds])].sort((a,b) => a-b)) {
        const o = await this.lock(tx, user, orderId);
        if (closed(o) || !o.profileSyncEnabled || o.customerId !== main.customerId)
          throw new BadRequestException('请选择该客户有效且已开启同步的订单');
        const candidate = (await this.candidates(tx, o)).find(c=>c.serviceId===serviceId);
        if (!candidate) throw new BadRequestException('请选择与所选订单对应的学生服务');
        if (expected && orderId===id && expected!==revision(o,candidate))
          throw new BadRequestException('订单或服务已变更，请刷新后重新确认');
        confirmed.push(o);
      }
      for (const o of confirmed) {
        await tx.$queryRaw`SELECT crm.attach_profile_service(${o.orderNo},${serviceId},false,${user.name})`;
      }
      return { serviceId };
    }, { timeout: 15000 }).catch((error: unknown) => {
      const detail = (error as { meta?: { message?: string } })?.meta?.message;
      const reason = String(detail || error).match(/PROFILE_LINK: ([^\r\n`]+)/)?.[1];
      if (reason) throw new BadRequestException(reason);
      throw error;
    });
  }
}
