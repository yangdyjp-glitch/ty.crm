import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  CommissionStatus,
  CustomerMainStatus,
  FundSettlementMode,
  OrderStatus,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../auth/current-user.decorator';
import { customerScopeWhere } from '../common/scope';

@Injectable()
export class NotificationsService {
  constructor(private prisma: PrismaService) {}

  /** 创建通知（去重：同用户+类型+关联对象已有未读则跳过） */
  async create(p: {
    userId: number;
    type: string;
    title: string;
    content?: string;
    relatedType?: string;
    relatedId?: number;
  }) {
    const exists = await this.prisma.notification.findFirst({
      where: {
        userId: p.userId,
        type: p.type,
        relatedType: p.relatedType ?? null,
        relatedId: p.relatedId ?? null,
        isRead: false,
      },
    });
    if (exists) return exists;
    return this.prisma.notification.create({ data: p });
  }

  async listForUser(user: AuthUser, unreadOnly: boolean) {
    const rows = await this.prisma.notification.findMany({
      where: { userId:user.id, ...(unreadOnly ? { isRead: false } : {}) },
      orderBy: { id: 'desc' },
      take: 100,
    });
    // Notifications may outlive assignments. Do not expose a former customer's name or number.
    const ids = (kind:string) => rows.filter(n=>n.relatedType===kind && n.relatedId).map(n=>n.relatedId!);
    const customers=ids('Customer'),orders=ids('Order');
    const scope={deletedAt:null,...customerScopeWhere(user)};
    const [allowedCustomers,allowedOrders]=await Promise.all([
      customers.length?this.prisma.customer.findMany({where:{AND:[scope,{id:{in:customers}}]},select:{id:true}}):[] as {id:number}[],
      orders.length?this.prisma.order.findMany({where:{id:{in:orders},deletedAt:null,customer:scope},select:{id:true}}):[] as {id:number}[],
    ]);
    return rows.map(n=>{
      const denied=n.relatedType==='Customer' ? !allowedCustomers.some(c=>c.id===n.relatedId)
        : n.relatedType==='Order' ? !allowedOrders.some(o=>o.id===n.relatedId)
        : n.relatedType==='Commission' && user.role!==UserRole.ADMIN;
      return denied ? {id:n.id,isRead:n.isRead,title:'记录已移除或当前无访问权限',unavailable:true} : n;
    });
  }

  async unreadCount(userId: number) {
    return { count: await this.prisma.notification.count({ where: { userId, isRead: false } }) };
  }

  async markRead(userId: number, id: number) {
    await this.prisma.notification.updateMany({ where: { id, userId }, data: { isRead: true } });
    return { ok: true };
  }

  async markAllRead(userId: number) {
    await this.prisma.notification.updateMany({ where: { userId, isRead: false }, data: { isRead: true } });
    return { ok: true };
  }

  /** 定时扫描：逾期未跟进 / 分成待审核 / 未缴尾款 → 生成通知 */
  @Cron(CronExpression.EVERY_30_MINUTES)
  async scan() {
    const now = new Date();

    const overdue = await this.prisma.customer.findMany({
      where: {
        deletedAt: null,
        salesMembers: { some: { removedAt: null } },
        nextFollowUpAt: { lt: now },
        mainStatus: { in: [CustomerMainStatus.NEW_LEAD, CustomerMainStatus.FOLLOWING] },
      },
      select: { id: true, name: true, salesMembers: { where: { removedAt: null }, select: { userId: true } } },
    });
    for (const c of overdue) {
      for (const member of c.salesMembers) {
      await this.create({
        userId: member.userId,
        type: 'OVERDUE_FOLLOWUP',
        title: `客户「${c.name}」已逾期未跟进`,
        relatedType: 'Customer',
        relatedId: c.id,
      });
      }
    }

    const pendingReview = await this.prisma.commission.count({
      where: { deletedAt: null, status: CommissionStatus.PENDING_REVIEW, suspended: false,
        fundSettlementMode: FundSettlementMode.COMPANY_REBATE, payableAmount: { gt: 0 }, unpaidAmount: { gt: 0 }, order: { deletedAt: null } },
    });
    if (pendingReview > 0) {
      const admins = await this.prisma.user.findMany({
        where: { role: UserRole.ADMIN, status: 'active' },
        select: { id: true },
      });
      for (const a of admins) {
        await this.create({
          userId: a.id,
          type: 'COMMISSION_REVIEW',
          title: `有 ${pendingReview} 笔渠道分成待审核`,
          relatedType: 'Commission',
        });
      }
    }

    const unpaid = await this.prisma.order.findMany({
      where: { deletedAt: null, status: OrderStatus.PARTIAL_PAID },
      select: { id: true, orderNo: true, customer: { select: { name: true, salesMembers: { where: { removedAt: null }, select: { userId: true } } } } },
    });
    for (const o of unpaid) {
      for (const member of o.customer.salesMembers) {
        await this.create({
          userId: member.userId,
          type: 'UNPAID_BALANCE',
          title: `订单 ${o.orderNo}（${o.customer.name}）有未缴尾款`,
          relatedType: 'Order',
          relatedId: o.id,
        });
      }
    }

    return {
      scanned: { overdue: overdue.length, pendingReview, unpaid: unpaid.length },
    };
  }
}
