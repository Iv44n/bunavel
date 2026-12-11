// bunavel's HTTP features, one BENCH_GROUP per process (see bench/http/features.ts).
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Post,
  Sse,
  UploadedFile,
  Version,
  csrfToken,
  signedCookies,
  type Ctx,
  type ModuleImport,
} from 'bunavel';
import { IdempotencyModule, Idempotent } from 'bunavel/idempotency';
import { SessionModule, session } from 'bunavel/session';
import { z } from 'zod';
import { BIG, GROUP, ORIGIN, PORT, SECRET, exported, needs, user } from './shared';

@Controller()
class HealthController {
  @Get('/health')
  health() {
    return 'ok';
  }
}

@Controller()
class FeaturesController {
  @Get('/data')
  data() {
    return BIG;
  }

  @Get('/users/:id')
  user(ctx: Ctx<'/users/:id'>) {
    return user(ctx.params.id);
  }

  @Get('/cors')
  cors() {
    return { ok: true };
  }

  @Post('/cors')
  corsPost() {
    return { ok: true };
  }

  @Get('/debug/spans')
  spans() {
    return String(exported.spans);
  }
}

const Sku = z.object({ sku: z.string() });

@Controller()
class CsrfController {
  @Get('/csrf/token')
  token(ctx: Ctx<'/csrf/token'>) {
    return { token: csrfToken(ctx) };
  }

  @Post('/csrf', { body: Sku })
  submit(ctx: Ctx<'/csrf', { body: typeof Sku }>) {
    ctx.status(201);

    return { ok: true, sku: ctx.body.sku };
  }
}

@Controller()
class SignedController {
  @Get('/signed/issue')
  issue(ctx: Ctx<'/signed/issue'>) {
    signedCookies(ctx).set('sid', 'abc123');

    return {};
  }

  @Get('/signed')
  signed(ctx: Ctx<'/signed'>) {
    const cookies = signedCookies(ctx);
    const sid = cookies.get('sid');

    cookies.set('seen', '1');

    return { sid };
  }
}

@Controller()
class SessionController {
  @Get('/session/start')
  async start(ctx: Ctx<'/session/start'>) {
    await session(ctx).set('user', 'u1');

    return {};
  }

  @Get('/session')
  async read(ctx: Ctx<'/session'>) {
    return { user: await session<{ user: string }>(ctx).get('user') };
  }

  @Post('/session')
  async write(ctx: Ctx<'/session'>) {
    const s = session<{ views: number }>(ctx);

    await s.set('views', ((await s.get('views')) ?? 0) + 1);
    ctx.status(201);

    return { ok: true };
  }
}

@Controller({ path: 'users', version: '1' })
class VersionedUsers {
  @Get(':id')
  v1(ctx: Ctx<':id'>) {
    return { ...user(ctx.params.id), v: 1 };
  }

  @Get(':id')
  @Version('2')
  v2(ctx: Ctx<':id'>) {
    return { ...user(ctx.params.id), v: 2 };
  }
}

const Payment = z.object({ amount: z.number() });

@Controller()
class PaymentsController {
  @Post('/payments', { body: Payment })
  @Idempotent()
  pay(ctx: Ctx<'/payments', { body: typeof Payment }>) {
    ctx.status(201);

    return { id: 1, amount: ctx.body.amount };
  }
}

@Controller()
class StreamController {
  @Sse('/sse')
  async *events() {
    for (let i = 0; i < 10; i++) yield { data: { i } };
  }
}

const Upload = { file: UploadedFile({ maxSize: '1mb' }) };
const UploadFields = z.object({ name: z.string() });

@Controller()
class UploadController {
  @Post('/upload', { files: Upload, body: UploadFields })
  upload(ctx: Ctx<'/upload', { files: typeof Upload; body: typeof UploadFields }>) {
    ctx.status(201);

    return { name: ctx.body.name, size: ctx.files.file.size };
  }
}

const groupControllers: Record<string, Function[]> = {
  csrf: [CsrfController],
  signed: [SignedController],
  session: [SessionController],
  'version-uri': [VersionedUsers],
  'version-header': [VersionedUsers],
  idempotency: [PaymentsController],
  sse: [StreamController],
  upload: [UploadController],
};

const imports: ModuleImport[] = [];

if (needs('session')) imports.push(SessionModule.forRoot({ secret: SECRET }));

if (needs('idempotency')) imports.push(IdempotencyModule.forRoot());

if (needs('logger', 'all')) {
  const { LoggerModule } = await import('bunavel/logger');

  imports.push(
    LoggerModule.forRoot({ level: 'info', format: 'json', destination: { path: '/dev/null' } }),
  );
}

if (needs('tracing', 'all')) {
  const { TelemetryModule, alwaysOn } = await import('bunavel/telemetry');

  imports.push(
    TelemetryModule.forRoot({
      serviceName: 'bench',
      tracing: {
        sampler: alwaysOn,
        exporter: {
          export: async (spans) => {
            exported.spans += spans.length;

            return { ok: true };
          },
        },
      },
      metrics: false,
    }),
  );
}

const versioned = GROUP.startsWith('version');

@Module({
  imports,
  controllers: [
    HealthController,
    ...(versioned ? [] : [FeaturesController]),
    ...(groupControllers[GROUP] ?? []),
  ] as never[],
})
class AppModule {}

const app = await Bunavel.create(AppModule);

// Express's compression and @fastify/compress use gzip level 6 and Brotli quality 4 by default;
// bunavel's default preset is gzip 4, so the levels are set to theirs.
if (needs('compress', 'all')) app.useCompression({ quality: { gzip: 6, br: 4 } });

if (needs('cors', 'all')) app.enableCors({ origin: [ORIGIN], credentials: true });

if (needs('helmet', 'all')) app.useSecurityHeaders();

if (needs('csrf')) app.useCsrf({ token: true, secret: SECRET });

if (needs('signed')) app.useSignedCookies({ keys: [SECRET] });

if (needs('version-uri')) app.enableVersioning({ type: 'uri' });

if (needs('version-header')) app.enableVersioning({ type: 'header', header: 'X-API-Version' });

if (needs('prefix')) app.setGlobalPrefix('api', { exclude: ['health'] });

await app.listen(PORT);
