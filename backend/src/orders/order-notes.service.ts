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
import { createHash } from 'node:crypto';
import { AuthUser } from '../auth/current-user.decorator';
import { customerScopeWhere } from '../common/scope';
import { PrismaService } from '../prisma/prisma.service';
import { CreateOrderNoteDto } from './dto/order.dto';

export const screenshotLimit = 10 * 1024 * 1024;
export const maxScreenshots = 9;
export type Screenshot = { buffer: Buffer<ArrayBuffer>; mimetype: string; size: number };
const imageValidator = new FileTypeValidator({
  fileType: /^image\/(png|jpeg|webp)$/,
  overrideMimeType: true,
});

// The full image is fetched separately, only when a reader opens it.
export const orderNoteSelect = {
  id: true, body: true, imageType: true, createdAt: true,
  author: { select: { name: true } },
  screenshots: { select: { imageType: true }, orderBy: { position: 'asc' } },
} satisfies Prisma.OrderNoteSelect;

type NoteRow = Prisma.OrderNoteGetPayload<{ select: typeof orderNoteSelect }>;

export function orderNoteSummary({ id, body, author, createdAt, imageType, screenshots }: NoteRow) {
  return {
    id, body, author, createdAt,
    // Older clients use imageType and the unnumbered first-image URL.
    imageType: screenshots[0]?.imageType ?? imageType,
    screenshotCount: screenshots.length || (imageType ? 1 : 0),
  };
}

function sha256(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

@Injectable()
export class OrderNotesService {
  constructor(private prisma: PrismaService) {}

  async add(user: AuthUser, orderId: number, dto: CreateOrderNoteDto, images: Screenshot[] = []) {
    if (user.role !== UserRole.ADMIN) throw new ForbiddenException('仅管理员可添加订单备注');
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('请填写备注内容');
    if (images.length > maxScreenshots) throw new BadRequestException(`每条备注最多上传 ${maxScreenshots} 张截图`);
    for (const image of images) {
      if (image.buffer.length > screenshotLimit) throw new PayloadTooLargeException('截图不能超过 10 MB');
      if (!await imageValidator.isValid(image)) {
        throw new BadRequestException('请选择 PNG、JPG 或 WebP 格式的截图');
      }
    }
    const hashes = images.map(image => sha256(image.buffer));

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
        select: {
          ...orderNoteSelect, screenshot: true,
          screenshots: { ...orderNoteSelect.screenshots, select: { imageType: true, sha256: true } },
        },
      });
      if (prior) {
        const saved = prior.screenshot ? [sha256(prior.screenshot)] : prior.screenshots.map(s => s.sha256);
        if (prior.body !== body || saved.length !== hashes.length || saved.some((hash, i) => hash !== hashes[i])) {
          throw new ConflictException('这次提交的内容已变化，请重新添加备注');
        }
        return orderNoteSummary(prior);
      }

      const note = await tx.orderNote.create({
        data: { ...key, body },
        select: { id: true },
      });
      // Keep each binary insert small while committing the entire note atomically.
      for (const [i, image] of images.entries()) {
        await tx.orderNoteScreenshot.create({
          data: {
            noteId: note.id, position: i + 1, imageType: image.mimetype,
            sha256: hashes[i], bytes: image.buffer,
          },
          select: { position: true },
        });
      }
      await tx.auditLog.create({ data: {
        operatorId: user.id, relatedType: 'Order', relatedId: orderId, action: 'ADD_ORDER_NOTE',
        newValue: JSON.stringify({ noteId: note.id, hasScreenshot: images.length > 0, screenshotCount: images.length }),
      } });
      return orderNoteSummary(await tx.orderNote.findUniqueOrThrow({
        where: { id: note.id }, select: orderNoteSelect,
      }));
    }, { timeout: 60000 });
  }

  async screenshot(user: AuthUser, orderId: number, noteId: number, position = 1) {
    if (!Number.isSafeInteger(position) || position < 1 || position > maxScreenshots) {
      throw new NotFoundException('截图不存在或无权访问');
    }
    const note = await this.prisma.orderNote.findFirst({
      where: {
        id: noteId, orderId,
        order: { deletedAt: null, customer: { ...customerScopeWhere(user), deletedAt: null } },
      },
      select: {
        screenshot: true, imageType: true,
        screenshots: { where: { position }, select: { bytes: true, imageType: true } },
      },
    });
    const shot = note?.screenshots[0];
    if (shot) return { bytes: shot.bytes, type: shot.imageType };
    if (position === 1 && note?.screenshot && note.imageType) {
      return { bytes: note.screenshot, type: note.imageType };
    }
    throw new NotFoundException('截图不存在或无权访问');
  }
}
