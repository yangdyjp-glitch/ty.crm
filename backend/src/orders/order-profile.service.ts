import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../auth/current-user.decorator';
import { customerScopeWhere } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';

type Tx = Prisma.TransactionClient;
const profileSelect = {
  id: true, customerId: true, orderNo: true, profileSyncEnabled: true, signedCustomerName: true,
  customer: { select: { name: true, realName: true } },
  product: { select: { name: true, category: true } },
  profileServices: { orderBy: { linkedAt: 'asc' as const }, select: { serviceId: true, frozen: true } },
} satisfies Prisma.OrderSelect;
type Order = Prisma.OrderGetPayload<{select: typeof profileSelect}>;
type Candidate = { serviceId: string; studentId: string; studentName: string; project: string; phase: string; channel: string; firstMonth: string };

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
    if (!ids.length) return new Map<string, Prisma.JsonObject>();
    const rows = await tx.$queryRaw<{service_id: string; feedback: Prisma.JsonObject}[]>`
      SELECT service_id,feedback FROM sprofile.crm_service_feedback WHERE service_id IN (${Prisma.join(ids)})`;
    return new Map(rows.map(r => [r.service_id, r.feedback]));
  }

  private summaries(orders: Order[], live: Map<string, Prisma.JsonObject>) {
    return orders.map(o => ({
      orderId: o.id, orderNo: o.orderNo, product: o.product.name, enabled: o.profileSyncEnabled,
      services: o.profileServices.map(l => o.profileSyncEnabled ? live.get(l.serviceId) : l.frozen).filter(Boolean),
    }));
  }

  private async candidates(tx: Tx, o: Order) {
    const name = o.signedCustomerName || o.customer.realName || o.customer.name;
    const kind = o.product.category === '申请' ? 'application' : o.product.category === '授课' ? 'teaching' : '';
    return tx.$queryRaw<Candidate[]>`
      SELECT service_id AS "serviceId",student_id AS "studentId",student_name AS "studentName",project,phase,channel,first_month AS "firstMonth"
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
        WHERE sibling."customerId"=${o.customerId}
          AND crm.profile_name(s.student_name)=crm.profile_name(${o.signedCustomerName || o.customer.realName || o.customer.name})
          AND (s.category=${o.product.category || ''} OR s.category NOT IN ('申请','授课') OR ${o.product.category || ''} NOT IN ('申请','授课'))
        ORDER BY s.order_no` : [];
      return { ...this.summaries([o], live)[0], signedName: o.signedCustomerName || o.customer.realName || o.customer.name,
        signing: matchingOrders.find(row => row.id === id), relatedOrders: matchingOrders.filter(row => row.id !== id),
        candidates: o.profileSyncEnabled ? await this.candidates(tx, o) : [] };
    }, { isolationLevel: 'RepeatableRead' });
  }

  customer(user: AuthUser, id: number) {
    return this.prisma.$transaction(async tx => {
      const c = await tx.customer.findFirst({ where: { id, deletedAt: null, ...customerScopeWhere(user) }, select: { id: true } });
      if (!c) throw new NotFoundException('客户不存在');
      const orders = await tx.order.findMany({ where: { customerId: id, deletedAt: null,
        OR: [{ profileSyncEnabled: true }, { profileServices: { some: {} } }] }, select: profileSelect, orderBy: { signedAt: 'desc' } });
      const live = await this.live(tx, orders.filter(o => o.profileSyncEnabled).flatMap(o => o.profileServices.map(l => l.serviceId)));
      return this.summaries(orders, live);
    }, { isolationLevel: 'RepeatableRead' });
  }

  setEnabled(user: AuthUser, id: number, enabled: boolean) {
    return this.prisma.$transaction(async tx => {
      const o = await this.lock(tx, user, id);
      if (o.profileSyncEnabled === enabled) return { enabled };
      if (!enabled) {
        const snapshots = await this.live(tx, o.profileServices.map(l => l.serviceId));
        for (const link of o.profileServices) {
          const feedback = snapshots.get(link.serviceId);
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

  link(user: AuthUser, id: number, serviceId: string, otherOrderIds: number[] = []) {
    return this.prisma.$transaction(async tx => {
      const main = await this.order(tx, user, id);
      for (const orderId of [...new Set([id, ...otherOrderIds])].sort((a,b) => a-b)) {
        const o = await this.lock(tx, user, orderId);
        if (!o.profileSyncEnabled || o.customerId !== main.customerId) throw new BadRequestException('请选择该客户已开启同步的订单');
        if (!(await this.candidates(tx, o)).some(c => c.serviceId === serviceId))
          throw new BadRequestException('请选择与所选订单对应的学生服务');
        await tx.$queryRaw`SELECT crm.attach_profile_service(${o.orderNo},${serviceId},false,${user.name})`;
      }
      return { serviceId };
    }, { timeout: 15000 });
  }
}
