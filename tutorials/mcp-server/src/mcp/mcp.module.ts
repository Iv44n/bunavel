import { Module } from 'bunavel';
import { McpRegistry } from './mcp.registry';
import { McpServer } from './mcp.server';

/** The protocol core. Global, so any feature module can register tools in `McpRegistry`. */
@Module({
  global: true,
  providers: [McpRegistry, McpServer],
  exports: [McpRegistry, McpServer],
})
export class McpModule {}
