import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { CreateUserDto, UpdateUserDto } from './dto/user.dto';

const safeSelect = {
  id: true,
  username: true,
  name: true,
  phone: true,
  email: true,
  role: true,
  status: true,
  createdAt: true,
};

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService) {}

  list(role?: UserRole) {
    return this.prisma.user.findMany({
      where: { deletedAt: null, ...(role ? { role } : {}) },
      select: safeSelect,
      orderBy: { id: 'asc' },
    });
  }

  options(role?: UserRole | UserRole[]) {
    const roleWhere = Array.isArray(role) ? { role: { in: role } } : role ? { role } : {};
    return this.prisma.user.findMany({
      where: { deletedAt: null, status: 'active', ...roleWhere },
      select: { id: true, name: true, username: true, role: true },
      orderBy: { id: 'asc' },
    });
  }

  async create(dto: CreateUserDto) {
    const passwordHash = await bcrypt.hash(dto.password, 10);
    return this.prisma.user.create({
      data: {
        username: dto.username,
        name: dto.name,
        phone: dto.phone,
        email: dto.email,
        role: dto.role,
        passwordHash,
      },
      select: safeSelect,
    });
  }

  async rename(id:number, body:{name:string; previous:string}) {
    const name=typeof body?.name==='string' ? body.name.trim() : '';
    if (!name || name.length>50 || /[\u0000-\u001f\u007f]/.test(name) ||
        typeof body.previous!=='string' || Object.keys(body).some(k=>!['name','previous'].includes(k)))
      throw new BadRequestException('仅可修改 CRM 显示名，请输入 1 至 50 个字符');
    const {count}=await this.prisma.user.updateMany({
      where:{id,deletedAt:null,name:body.previous}, data:{name},
    });
    if (!count) throw new ConflictException('姓名已变化或用户已移除，请刷新后重试');
    return {id,name};
  }

  async update(id: number, dto: UpdateUserDto) {
    const data: Record<string, unknown> = {
      name: dto.name,
      role: dto.role,
      phone: dto.phone,
      email: dto.email,
      status: dto.status,
    };
    if (dto.password) {
      data.passwordHash = await bcrypt.hash(dto.password, 10);
    }
    return this.prisma.user.update({
      where: { id },
      data,
      select: safeSelect,
    });
  }

  async remove(currentUserId: number, id: number) {
    if (id === currentUserId) {
      throw new BadRequestException('不能删除当前登录的自己');
    }
    return this.prisma.user.update({
      where: { id },
      data: { deletedAt: new Date(), status: 'disabled' },
      select: safeSelect,
    });
  }
}
