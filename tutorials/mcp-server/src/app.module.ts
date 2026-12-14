import { Module, type RequestContext } from 'bunavel';
import { AuthModule, safeEqual } from 'bunavel/auth';
import { ThrottlerModule, minutes } from 'bunavel/throttler';
import { HelpdeskModule } from './helpdesk/helpdesk.module';
import { HttpConfigModule } from './http/http-config.module';
import { HTTP_CONFIG, type HttpConfig } from './http/http.config';
import { OriginGuard } from './http/guards/origin.guard';
import { McpController } from './http/mcp.controller';

const bearer = (ctx: RequestContext) =>
  /^Bearer (.+)$/.exec(ctx.headers.get('authorization') ?? '')?.[1];

/** The HTTP app: the helpdesk behind the Streamable HTTP transport, with a token and a rate limit. */
@Module({
  imports: [
    HelpdeskModule,
    HttpConfigModule,
    AuthModule.forRootAsync({
      imports: [HttpConfigModule],
      inject: [HTTP_CONFIG],
      useFactory: (config: HttpConfig) => ({
        authenticate: (ctx) => {
          const token = bearer(ctx);

          return token && safeEqual(token, config.token) ? { id: 'mcp-client' } : null;
        },
      }),
    }),
    // MCP calls a minute per client IP (MCP_RATE_LIMIT, default 300). Counted before the token
    // is checked, so the limit also slows down anyone guessing tokens.
    ThrottlerModule.forRootAsync({
      imports: [HttpConfigModule],
      inject: [HTTP_CONFIG],
      useFactory: (config: HttpConfig) => [{ ttl: minutes(1), limit: config.rateLimit }],
    }),
  ],
  controllers: [McpController],
  providers: [OriginGuard],
})
export class AppModule {}
