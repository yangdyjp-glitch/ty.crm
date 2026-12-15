import {
  IsDateString,
  IsBoolean,
  IsArray,
  ArrayUnique,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { Currency, FundSettlementMode } from '@prisma/client';

export class CreateOrderDto {
  @IsOptional() @IsBoolean() profileSyncEnabled?: boolean;
  @IsInt() customerId: number;
  @IsOptional() @IsString() signedCustomerName?: string;
  @IsOptional() @IsString() expectedRealName?: string;
  @IsInt() productId: number;
  @IsEnum(Currency) currency: Currency;
  @IsOptional() @IsNumber() @Min(0) unitPrice?: number;
  @IsOptional() @IsInt() @Min(1) quantity?: number;
  @IsOptional() @IsNumber() @Min(0) originalPrice?: number;
  @IsOptional() @IsNumber() @Min(0) discountAmount?: number;
  @IsOptional() @IsDateString() signedAt?: string;
  @IsOptional() @IsString() contractNo?: string;
  @IsOptional() @IsEnum(FundSettlementMode) fundSettlementMode?: FundSettlementMode;
  @IsOptional() @IsString() remark?: string;

  // 签约：首款（必填）+ 尾款（选填），各生成一条待确认收款
  @IsNumber() @Min(0) firstPaymentAmount: number;
  @IsOptional() @IsNumber() @Min(0) tailPaymentAmount?: number;
  @IsOptional() @IsString() firstPaymentMethod?: string;
  @IsOptional() @IsDateString() firstPaymentPaidAt?: string;
}

export class CreateOrderNoteDto {
  @IsString()
  @Matches(/\S/, { message: '请填写备注内容' })
  @MaxLength(4000, { message: '备注最多 4000 字' })
  body: string;

  @IsUUID('4')
  requestId: string;
}

export class ProfileSyncDto {
  @IsBoolean() enabled: boolean;
}
export class ProfileLinkDto {
  @IsString() serviceId: string;
  @IsOptional() @IsArray() @ArrayUnique() @IsInt({ each: true }) otherOrderIds?: number[];
  @IsOptional() @IsString() expected?: string;
}

export class UpdateOrderDto {
  @IsOptional() @IsNumber() @Min(0) unitPrice?: number;
  @IsOptional() @IsInt() @Min(1) quantity?: number;
  @IsOptional() @IsNumber() @Min(0) originalPrice?: number;
  @IsOptional() @IsNumber() @Min(0) discountAmount?: number;
  @IsOptional() @IsString() contractNo?: string;
  @IsOptional() @IsDateString() signedAt?: string;
  @IsOptional() @IsString() remark?: string;
}
