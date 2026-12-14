import { Module } from 'bunavel';
import { PartnersController } from './partners.controller';

/** WebhookEndpoints and WebhookDeliveries come from the global WebhooksModule. */
@Module({ controllers: [PartnersController] })
export class PartnersModule {}
