import { Module } from 'bunavel';
import { McpModule } from '../mcp/mcp.module';
import { HelpdeskMcp } from './helpdesk.mcp';
import { TicketsService } from './tickets.service';

/** The helpdesk feature. Both transports boot from it: the HTTP app imports it, stdio runs it. */
@Module({
  imports: [McpModule],
  providers: [TicketsService, HelpdeskMcp],
  exports: [TicketsService],
})
export class HelpdeskModule {}
