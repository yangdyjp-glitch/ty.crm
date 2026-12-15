import {
  BadRequestException,
  ConflictException,
  FileTypeValidator,
  ForbiddenException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { AuthUser } from '../auth/current-user.decorator';
import { customerScopeWhere } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import { CreateOrderNoteDto } from './dto/order.dto';

export const screenshotLimit = 10 * 1024 * 1024;
export type Screenshot = { buffer: Buffer<ArrayBuffer>; mimetype: string; size: number };
const imageValidator = new FileTypeValidator({
  fileType: /^image\/(png|jpeg|webp)$/,
  overrideMimeType: true,
});

// The full image is fetched separately, only when a reader opens it.
export const orderNoteSelect = {
  id: true, body: true, imageType: true, createdAt: true,
  author: { select: { name: true } },
} satisfies Prisma.OrderNoteSelect;

@Injectable()
export class OrderNotesService {
  constructor(private prisma: PrismaService) {}

  async add(user: AuthUser, orderId: number, dto: CreateOrderNoteDto, image?: Screenshot) {
    if (user.role !== UserRole.ADMIN) throw new ForbiddenException('仅管理员可添加订单备注');
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('请填写备注内容');
    if (image) {
      if (image.buffer.length > screenshotLimit) throw new PayloadTooLargeException('截图不能超过 10 MB');
      if (!await imageValidator.isValid(image)) {
        throw new BadRequestException('请选择 PNG、JPG 或 WebP 格式的截图');
      }
    }

    return this.prisma.$transaction(async (tx) => {
      // Serialize retries with other submissions and order deletion.
      const rows = await tx.$queryRaw<{ id: number }[]>`
        SELECT o.id FROM "Order" o JOIN "Customer" c ON c.id = o."customerId"
        WHERE o.id = ${orderId} AND o."deletedAt" IS NULL AND c."deletedAt" IS NULL
        FOR UPDATE OF o`;
      if (!rows.length) throw new NotFoundException('订单不存在或无权访问');

      const key = { orderId, authorId: user.id, requestId: dto.requestId };
      const prior = await tx.orderNote.findUnique({
        where: { orderId_authorId_requestId: key },
        select: { ...orderNoteSelect, screenshot: true },
      });
      if (prior) {
        const { screenshot, ...note } = prior;
        const sameImage = screenshot ? image?.buffer.equals(screenshot) : !image;
        if (note.body !== body || !sameImage) throw new ConflictException('这次提交的内容已变化，请重新添加备注');
        return note;
      }

      const note = await tx.orderNote.create({
        data: { ...key, body, imageType: image?.mimetype, screenshot: image?.buffer },
        select: orderNoteSelect,
      });
      await tx.auditLog.create({ data: {
        operatorId: user.id, relatedType: 'Order', relatedId: orderId, action: 'ADD_ORDER_NOTE',
        newValue: JSON.stringify({ noteId: note.id, hasScreenshot: !!image }),
      } });
      return note;
    }, { timeout: 30000 });
  }

  async screenshot(user: AuthUser, orderId: number, noteId: number) {
    const note = await this.prisma.orderNote.findFirst({
      where: {
        id: noteId, orderId,
        order: { deletedAt: null, customer: { ...customerScopeWhere(user), deletedAt: null } },
      },
      select: { screenshot: true, imageType: true },
    });
    if (!note?.screenshot || !note.imageType) throw new NotFoundException('截图不存在或无权访问');
    return { bytes: note.screenshot, type: note.imageType };
  }
}
