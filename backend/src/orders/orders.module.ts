import { Module } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { OrderProfileService } from './order-profile.service';
import { OrderNotesService } from './order-notes.service';
import { OrdersController } from './orders.controller';
import { CustomersModule } from '../customers/customers.module';
import { CommissionsModule } from '../commissions/commissions.module';

@Module({
  imports: [CustomersModule, CommissionsModule],
  providers: [OrdersService, OrderProfileService, OrderNotesService],
  controllers: [OrdersController],
  exports: [OrdersService],
})
export class OrdersModule {}
