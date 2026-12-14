import { Module } from 'bunavel';
import { WEBHOOK_SECRET, webhookSecret } from './webhooks.config';
import { WebhooksController } from './webhooks.controller';

@Module({
  providers: [{ provide: WEBHOOK_SECRET, useFactory: webhookSecret }],
  controllers: [WebhooksController],
  exports: [WEBHOOK_SECRET],
})
export class WebhooksModule {}
