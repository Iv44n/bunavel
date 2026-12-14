import { Bunavel } from 'bunavel';
import { HelpdeskModule } from './helpdesk/helpdesk.module';
import { McpServer } from './mcp/mcp.server';
import { serveStdio } from './mcp/stdio.transport';

// The stdio transport: an MCP client starts this process and talks to it over stdin/stdout.
// No HTTP server and no token: the client that launched the process is the only one talking.
const app = await Bunavel.createApplicationContext(HelpdeskModule);

await serveStdio(app.get(McpServer));
await app.close();
