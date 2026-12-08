import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { DocumentExpiryReminderService } from './document-expiry-reminder.service';
import { PrismaModule } from '../prisma/prisma.module';
import { CommonModule } from '../common/common.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AlertsModule } from '../alerts/alerts.module';

@Module({
  imports: [PrismaModule, CommonModule, NotificationsModule, AlertsModule],
  controllers: [DocumentsController],
  providers: [DocumentsService, DocumentExpiryReminderService],
  exports: [DocumentsService],
})
export class DocumentsModule {}
