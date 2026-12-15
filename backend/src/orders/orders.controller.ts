import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { OrderStatus, UserRole } from '@prisma/client';
import { OrdersService } from './orders.service';
import { CreateOrderDto, CreateOrderNoteDto, UpdateOrderDto, ProfileSyncDto, ProfileLinkDto } from './dto/order.dto';
import { OrderNotesService, maxScreenshots, screenshotLimit, type Screenshot } from './order-notes.service';
import { OrderProfileService } from './order-profile.service';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser, AuthUser } from '../auth/current-user.decorator';

@Controller('orders')
@Roles(UserRole.SALES, UserRole.BUSINESS_SUPERVISOR, UserRole.ADMIN)
export class OrdersController {
  constructor(
    private orders: OrdersService,
    private profiles: OrderProfileService,
    private notes: OrderNotesService,
  ) {}

  @Post(':id/notes')
  @Roles(UserRole.ADMIN)
  @UseInterceptors(FilesInterceptor('screenshot', maxScreenshots, {
    limits: { files: maxScreenshots, fileSize: screenshotLimit + 1, fields: 2, fieldSize: 16 * 1024 },
  }))
  addNote(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) orderId: number,
    @Body() dto: CreateOrderNoteDto,
    @UploadedFiles() images: Screenshot[],
  ) {
    return this.notes.add(user, orderId, dto, images);
  }

  @Get(':id/notes/:noteId/screenshot')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async screenshot(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) orderId: number,
    @Param('noteId', ParseIntPipe) noteId: number,
    @Query('position', new ParseIntPipe({ optional: true })) position?: number,
  ) {
    const image = await this.notes.screenshot(user, orderId, noteId, position);
    return new StreamableFile(image.bytes, { type: image.type, disposition: 'inline' });
  }

  @Get('customer/:id/profile')
  @Roles(UserRole.MARKET, UserRole.SALES, UserRole.BUSINESS_SUPERVISOR, UserRole.DOWNSTREAM_SALES, UserRole.ADMIN)
  customerProfile(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.profiles.customer(user, id);
  }

  @Get(':id/profile')
  profile(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.profiles.get(user, id);
  }

  @Patch(':id/profile-sync')
  profileSync(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() body: ProfileSyncDto) {
    return this.profiles.setEnabled(user, id, body.enabled);
  }

  @Post(':id/profile-links')
  linkProfile(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() body: ProfileLinkDto) {
    return this.profiles.link(user, id, body.serviceId, body.otherOrderIds,body.expected);
  }

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query()
    q: { customerId?: string; status?: OrderStatus; all?: string; page?: string; pageSize?: string },
  ) {
    return this.orders.list(user, q);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.orders.get(user, id);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateOrderDto) {
    return this.orders.create(user, dto);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN)
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateOrderDto,
  ) {
    return this.orders.update(user, id, dto);
  }

  @Post(':id/start-service')
  startService(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.orders.startService(user, id);
  }

  @Post(':id/complete-service')
  completeService(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.orders.completeService(user, id);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN)
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.orders.remove(user, id);
  }
}
