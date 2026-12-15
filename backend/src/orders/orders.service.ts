import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CommissionMethod,
  CommissionStatus,
  FundSettlementMode,
  OrderStatus,
  PaymentConfirmStatus,
  Prisma,
  RefundStatus,
  SettlementCondition,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CustomersService } from '../customers/customers.service';
import { CommissionsService } from '../commissions/commissions.service';
import { AuthUser } from '../auth/current-user.decorator';
import { customerScopeWhere } from '../common/scope';
import { customerSearchSelect } from '../common/customer-identity';
import { auditOrderMutation } from '../common/order-activity';
import { nextPairedNo } from '../common/util';
import { roundMoney } from '../common/finance';
import { readPage } from '../common/read-page';
import { hasSettledCommission } from '../common/commission-status';
import { CreateOrderDto, UpdateOrderDto } from './dto/order.dto';
import { orderNoteSelect, orderNoteSummary } from './order-notes.service';

@Injectable()
export class OrdersService {
  constructor(
    private prisma: PrismaService,
    private customers: CustomersService,
    private commissions: CommissionsService,
  ) {}

  async create(user: AuthUser, dto: CreateOrderDto) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: dto.customerId, deletedAt: null, ...customerScopeWhere(user) },
      include: { channel: true },
    });
    if (!customer) throw new NotFoundException('客户不存在或无权访问');
    const product = await this.prisma.product.findFirst({
      where: { id: dto.productId, deletedAt: null },
    });
    if (!product) throw new BadRequestException('项目不存在');

    if (
      customer.channel &&
      dto.fundSettlementMode === FundSettlementMode.COMPANY_DIRECT
    ) {
      throw new BadRequestException('第三方渠道订单不能使用公司直收模式');
    }
    const fundMode = customer.channel
      ? (dto.fundSettlementMode ?? customer.channel.fundSettlementMode)
      : FundSettlementMode.COMPANY_DIRECT;
    if (
      customer.channel?.settlementCondition ===
        SettlementCondition.ON_EACH_PAYMENT &&
      fundMode !== FundSettlementMode.COMPANY_REBATE
    ) {
      throw new BadRequestException('每笔到账后结算仅适用于公司代收·返佣');
    }
    const hasCommission = !!customer.channelId && product.participateCommission;
    if (hasCommission && customer.channel) {
      const configuredValue =
        customer.channel.commissionMethod === CommissionMethod.FIXED_AMOUNT
          ? customer.channel.defaultCommissionAmount
          : customer.channel.defaultCommissionRate;
      if (configuredValue == null) {
        throw new BadRequestException(
          `渠道“${customer.channel.name}”尚未配置返佣${
            customer.channel.commissionMethod === CommissionMethod.FIXED_AMOUNT
              ? '金额'
              : '比例'
          }，请先完善渠道设置`,
        );
      }
    }
    const quantity = dto.quantity ?? 1;
    const unitPrice =
      dto.unitPrice ??
      (dto.originalPrice != null ? dto.originalPrice / quantity : Number(product.standardPrice));
    const original = roundMoney(unitPrice * quantity);
    const discount = roundMoney(dto.discountAmount ?? 0);
    if (discount > original) {
      throw new BadRequestException('优惠金额不能大于应缴金额');
    }
    const receivable = roundMoney(original - discount);
    if (
      hasCommission &&
      customer.channel?.commissionMethod === CommissionMethod.FIXED_AMOUNT &&
      Number(customer.channel.defaultCommissionAmount) > receivable
    ) {
      throw new BadRequestException('固定返佣金额不能大于订单应收金额');
    }
    // 首款+尾款 ≠ 应收 时必须填写差异说明（存入备注）
    const paySum = roundMoney(
      dto.firstPaymentAmount + (dto.tailPaymentAmount ?? 0),
    );
    if (Math.abs(paySum - receivable) >= 0.01 && !dto.remark) {
      throw new BadRequestException('首款+尾款与应收不一致，请填写差异说明');
    }

    const hasTail = !!dto.tailPaymentAmount && dto.tailPaymentAmount > 0;

    const order = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customer.id} FOR UPDATE`;
      const currentCustomer = await tx.customer.findFirst({
        where: { id: customer.id, deletedAt: null, ...customerScopeWhere(user) },
        include: { channel: { select: { cooperationStatus: true } }, salesMembers: { where: { removedAt: null } } },
      });
      if (!currentCustomer) throw new NotFoundException('客户不存在或无权访问');
      const previousName = currentCustomer.realName ?? currentCustomer.name;
      const signedName = dto.signedCustomerName === undefined ? previousName : dto.signedCustomerName?.trim();
      if (!signedName) throw new BadRequestException('请填写签约客户真实姓名');
      if ((dto.expectedRealName !== undefined || signedName !== previousName) && dto.expectedRealName !== previousName) {
        throw new ConflictException('客户真实姓名已变化，请重新核对后签约');
      }
      if (currentCustomer.channelId !== customer.channelId) {
        throw new ConflictException('客户渠道已变化，请重新核对订单');
      }
      if (currentCustomer.channel?.cooperationStatus === 'TERMINATED') {
        throw new BadRequestException('客户原渠道已停用，请先在客户资料中确认并选择当前渠道再签约');
      }
      // Allocate paired numbers under the customer lock for simultaneous joint-sales orders.
      const orderNo = await nextPairedNo(tx.order, 'orderNo', 'DD', customer.customerNo);
      const contractNo = dto.contractNo || await nextPairedNo(tx.order, 'contractNo', 'HT', customer.customerNo);
      const firstPayNo = await nextPairedNo(tx.payment, 'paymentNo', 'SK', customer.customerNo);
      const tailPayNo = hasTail
        ? await nextPairedNo(tx.payment, 'paymentNo', 'SK', customer.customerNo, [firstPayNo]) : null;
      const o = await tx.order.create({
        data: {
          orderNo,
          signedCustomerName: signedName,
          profileSyncEnabled: dto.profileSyncEnabled ?? false,
          customerId: dto.customerId,
          productId: dto.productId,
          currency: dto.currency,
          fundSettlementMode: fundMode,
          signedById: user.id,
          salesSnapshotTaken: true,
          salesMembers: { create: currentCustomer.salesMembers.map((member) => ({ userId: member.userId })) },
          signedAt: dto.signedAt ? new Date(dto.signedAt) : new Date(),
          contractNo, // 自动合同号
          unitPrice,
          quantity,
          originalPrice: original,
          discountAmount: discount,
          receivableAmount: receivable,
          paidAmount: 0,
          unpaidAmount: receivable,
          status: OrderStatus.PENDING_PAYMENT,
          hasCommission,
          remark: dto.remark,
        },
      });
      if (signedName !== previousName) {
        await tx.customer.update({ where: { id: customer.id }, data: { realName: signedName } });
        await tx.auditLog.create({ data: {
          operatorId: user.id, relatedType: 'Customer', relatedId: customer.id,
          action: 'UPDATE_CUSTOMER', fieldName: 'realName',
          oldValue: JSON.stringify(previousName), newValue: JSON.stringify(signedName), reason: '签约 ' + orderNo,
        } });
      }
      // 首款（必填）→ 一条待确认收款
      await tx.payment.create({
        data: {
          paymentNo: firstPayNo,
          createdAt: o.createdAt,
          customerId: dto.customerId,
          orderId: o.id,
          amount: dto.firstPaymentAmount,
          currency: dto.currency,
          method: dto.firstPaymentMethod,
          paidAt: dto.firstPaymentPaidAt
            ? new Date(dto.firstPaymentPaidAt)
            : new Date(),
          confirmStatus: PaymentConfirmStatus.PENDING,
          createdById: user.id,
          remark: '首款',
        },
      });
      // 尾款（选填）→ 再加一条待确认收款
      if (hasTail) {
        await tx.payment.create({
          data: {
            paymentNo: tailPayNo!,
            createdAt: o.createdAt,
            customerId: dto.customerId,
            orderId: o.id,
            amount: dto.tailPaymentAmount!,
            currency: dto.currency,
            paidAt: new Date(),
            confirmStatus: PaymentConfirmStatus.PENDING,
            createdById: user.id,
            remark: '尾款',
          },
        });
      }
      await this.commissions.onOrderSigned(o.id, tx);
      return o;
    });

    // 客户主状态按订单聚合（新签约 → 已签约）
    await this.customers.recomputeMainStatus(dto.customerId, user);
    return this.get(user, order.id);
  }

  async list(
    user: AuthUser,
    q: { customerId?: string; status?: OrderStatus; all?: string; page?: string; pageSize?: string },
  ) {
    const showAll = q.all === '1' || q.all === 'true';
    const page = Math.max(1, parseInt(q.page || '1', 10));
    const pageSize = Math.min(100, Math.max(1, parseInt(q.pageSize || '20', 10)));
    const where: Prisma.OrderWhereInput = {
      deletedAt: null,
      customer: customerScopeWhere(user),
    };
    if (q.customerId) where.customerId = parseInt(q.customerId, 10);
    if (q.status) where.status = q.status;

    const [items, total] = await readPage(this.prisma, showAll,
      this.prisma.order.findMany({
        where,
        orderBy: { id: 'desc' },
        ...(showAll ? {} : { skip: (page - 1) * pageSize, take: pageSize }),
        include: {
          salesMembers: { include: { user: { select: { id: true, name: true } } } },
          customer: {
            select: {
              ...customerSearchSelect,
              id: true,
              ownerUserId: true,
            },
          },
          product: { select: { id: true, name: true, category: true } },
        },
      }),
      () => this.prisma.order.count({ where }),
    );
    return {
      items: items.map((item) => ({
        ...item,
        salesOwners: item.salesMembers.map((member) => member.user),
      })),
      total,
      page,
      pageSize,
    };
  }

  async get(user: AuthUser, id: number) {
    const o = await this.prisma.order.findFirst({
      where: { id, deletedAt: null, customer: { ...customerScopeWhere(user), deletedAt: null } },
      include: {
        notes: { select: orderNoteSelect, orderBy: { id: 'desc' } },
        salesMembers: { include: { user: { select: { id: true, name: true } } } },
        customer: { select: { id: true, name: true, customerNo: true } },
        product: true,
        payments: { where: { deletedAt: null }, orderBy: { id: 'desc' } },
        refunds: { where: { deletedAt: null }, orderBy: { id: 'desc' } },
        commission: true,
      },
    });
    if (!o) throw new NotFoundException('订单不存在或无权访问');
    return { ...o, notes: o.notes.map(orderNoteSummary), salesOwners: o.salesMembers.map((member) => member.user) };
  }

  private async loadScoped(user: AuthUser, id: number) {
    const o = await this.prisma.order.findFirst({
      where: { id, deletedAt: null, customer: customerScopeWhere(user) },
    });
    if (!o) throw new NotFoundException('订单不存在或无权访问');
    return o;
  }

  async update(user: AuthUser, id: number, dto: UpdateOrderDto) {
    const o = await this.loadScoped(user, id);
    const currentQuantity = o.quantity ?? 1;
    const quantity = dto.quantity ?? currentQuantity;
    const baseUnitPrice =
      dto.unitPrice ??
      (o.unitPrice != null ? Number(o.unitPrice) : Number(o.originalPrice) / currentQuantity);
    const changedUnitOrQuantity = dto.unitPrice !== undefined || dto.quantity !== undefined;
    const original = roundMoney(changedUnitOrQuantity
      ? baseUnitPrice * quantity
      : dto.originalPrice ?? Number(o.originalPrice));
    const unitPrice =
      changedUnitOrQuantity || dto.originalPrice === undefined
        ? baseUnitPrice
        : original / quantity;
    const discount = roundMoney(
      dto.discountAmount ?? Number(o.discountAmount),
    );
    if (discount > original) {
      throw new BadRequestException('优惠金额不能大于应缴金额');
    }
    const receivable = roundMoney(original - discount);
    if (receivable < Number(o.paidAmount)) {
      throw new BadRequestException('调整后的应收金额不能小于已确认收款');
    }
    const commission = await this.prisma.commission.findFirst({
      where: { orderId: id, deletedAt: null },
      select: {
        status: true,
        fundSettlementMode: true,
        commissionMethodSnapshot: true,
        commissionFixedAmountSnapshot: true,
        payableAmount: true,
        clawbackAmount: true,
      },
    });
    const amountChanged = receivable !== Number(o.receivableAmount);
    if (
      amountChanged &&
      commission?.fundSettlementMode === FundSettlementMode.COMPANY_REBATE &&
      commission.status === CommissionStatus.PAID
    ) {
      throw new BadRequestException('该订单返佣已支付，不能再修改订单金额');
    }
    if (
      amountChanged &&
      commission?.commissionMethodSnapshot === CommissionMethod.FIXED_AMOUNT &&
      Number(
        commission.commissionFixedAmountSnapshot ??
          Number(commission.payableAmount) + Number(commission.clawbackAmount),
      ) > receivable
    ) {
      throw new BadRequestException('调整后的应收金额不能小于固定返佣金额');
    }
    const unpaid = roundMoney(receivable - Number(o.paidAmount));
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id },
        data: {
          unitPrice,
          quantity,
          originalPrice: original,
          discountAmount: discount,
          contractNo: dto.contractNo,
          signedAt: dto.signedAt ? new Date(dto.signedAt) : undefined,
          remark: dto.remark,
          receivableAmount: receivable,
          unpaidAmount: unpaid,
        },
      });
      await auditOrderMutation(tx, user.id, id, 'UPDATE_ORDER', o, updated, [
        'contractNo', 'signedAt', 'unitPrice', 'quantity', 'originalPrice',
        'discountAmount', 'receivableAmount', 'unpaidAmount', 'remark',
      ]);
    });
    if (amountChanged && commission) {
      await this.commissions.onOrderAmountChanged(id);
    }
    return this.get(user, id);
  }

  async startService(user: AuthUser, id: number) {
    const o = await this.loadScoped(user, id);
    if (
      (
        [
          OrderStatus.REFUNDED,
          OrderStatus.CANCELLED,
          OrderStatus.COMPLETED,
        ] as OrderStatus[]
      ).includes(o.status)
    ) {
      throw new BadRequestException('该订单已终止/完成，无法开始服务');
    }
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({ where: { id }, data: { status: OrderStatus.IN_SERVICE } });
      await auditOrderMutation(tx, user.id, id, 'START_SERVICE', o, updated, ['status']);
    });
    await this.customers.recomputeMainStatus(o.customerId, user);
    return this.get(user, id);
  }

  async completeService(user: AuthUser, id: number) {
    const o = await this.loadScoped(user, id);
    if (o.status !== OrderStatus.IN_SERVICE) {
      throw new BadRequestException('仅服务中的订单可完成服务');
    }
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({ where: { id }, data: { status: OrderStatus.COMPLETED } });
      await auditOrderMutation(tx, user.id, id, 'COMPLETE_SERVICE', o, updated, ['status']);
    });
    await this.customers.recomputeMainStatus(o.customerId, user);
    // 结算条件=服务完成后 → 触发该订单分成进入待审核
    await this.commissions.onServiceCompleted(o.id);
    return this.get(user, id);
  }

  /** Only orders without executed financial history may be soft-deleted. */
  async remove(user: AuthUser, id: number) {
    const customerId = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE "orderId" = ${id} ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Commission" WHERE "orderId" = ${id} FOR UPDATE`;
      const order = await tx.order.findFirst({
        where: { id, deletedAt: null, customer: customerScopeWhere(user) }, include: { commission: true },
      });
      if (!order) throw new NotFoundException('订单不存在或无权访问');
      const confirmedPays = await tx.payment.findMany({
        where: {
          orderId: id,
          deletedAt: null,
          confirmStatus: PaymentConfirmStatus.CONFIRMED,
        },
        select: { paymentNo: true },
      });
      const executedRefunds = await tx.refund.findMany({
        where: { orderId: id, deletedAt: null, status: RefundStatus.REFUNDED },
        select: { refundNo: true },
      });
      const c = order.commission;
      const blockingCommissions = c && hasSettledCommission(c, Number(order.paidAmount)) ? [c.commissionNo] : [];
      const ledgerCount = await tx.channelLedger.count({ where: { OR: [
        { relatedOrderId: id }, ...(c ? [{ relatedCommissionId: c.id }] : []),
      ] } });
      if (confirmedPays.length || executedRefunds.length || blockingCommissions.length || ledgerCount > 0
        || Number(order.paidAmount) > 0 || Number(order.refundAmount) > 0) {
        throw new BadRequestException({
          message: '该订单存在已到账、已退款、已结算分成或往来记录，不能删除；如需更正，请先核对历史调整预览。',
          blockingPayments: confirmedPays.map((p) => p.paymentNo),
          blockingRefunds: executedRefunds.map((r) => r.refundNo), blockingCommissions,
        });
      }
      const now = new Date();
      await tx.payment.updateMany({
        where: { orderId: id, deletedAt: null },
        data: { deletedAt: now },
      });
      await tx.refund.updateMany({
        where: { orderId: id, deletedAt: null },
        data: { deletedAt: now },
      });
      await tx.commission.updateMany({
        where: { orderId: id, deletedAt: null },
        data: { deletedAt: now },
      });
      await tx.order.update({ where: { id }, data: { deletedAt: now } });
      await tx.auditLog.create({ data: {
        operatorId: user.id, relatedType: 'Order', relatedId: id, action: 'DELETE_UNSETTLED_ORDER',
        oldValue: JSON.stringify({ orderNo: order.orderNo, deletedAt: order.deletedAt }),
        newValue: JSON.stringify({ deletedAt: now }),
      } });
      return order.customerId;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 }).catch((error) => {
      if (error?.code === 'P2034') throw new ConflictException('订单或结算记录正在更新，请刷新后重试');
      throw error;
    });
    await this.customers.recomputeMainStatus(customerId, user);
    return { ok: true };
  }
}
