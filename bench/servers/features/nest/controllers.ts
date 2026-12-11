// Controllers of the Nest feature server. What differs per HTTP platform (cookies, CSRF tokens,
// sessions, uploads) goes through `platform`, which express.ts or fastify.ts fills in.
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  Sse,
  UploadedFile,
  UseInterceptors,
  Version,
  type PipeTransform,
} from '@nestjs/common';
import { Idempotent } from '@nestjs/idempotency';
import { FileInterceptor as ExpressFileInterceptor } from '@nestjs/platform-express';
import { FileInterceptor as NodeFileInterceptor } from '@nestjs/platform-node';
import { map, range } from 'rxjs';
import { z } from 'zod';
import { BIG, exported, user } from '../shared';

type Req = Record<string, unknown>;
type Res = Record<string, unknown>;
/** The platform's way to do what a feature needs, set up by express.ts or fastify.ts. */
export const platform = {
  csrfToken: (_req: Req, _res: Res): string => {
    throw new Error('CSRF is not set up');
  },
  readSigned: (_req: Req, _name: string): string | null => null,
  setSigned: (_res: Res, _name: string, _value: string): void => {},
  sessionGet: (_req: Req, _key: string): unknown => undefined,
  sessionSet: (_req: Req, _key: string, _value: unknown): void => {},
};

class ZodPipe implements PipeTransform {
  constructor(private readonly schema: z.ZodType) {}
  transform(value: unknown) {
    const r = this.schema.safeParse(value);

    if (!r.success) throw new BadRequestException(r.error.issues);

    return r.data;
  }
}

@Controller()
export class HealthController {
  @Get('health')
  health() {
    return 'ok';
  }
}

@Controller()
export class FeaturesController {
  @Get('data')
  data() {
    return BIG;
  }

  @Get('users/:id')
  user(@Param('id') id: string) {
    return user(id);
  }

  @Get('cors')
  cors() {
    return { ok: true };
  }

  @Post('cors')
  @HttpCode(200)
  corsPost() {
    return { ok: true };
  }

  @Get('debug/spans')
  spans() {
    return String(exported.spans);
  }
}

const Sku = z.object({ sku: z.string() });

@Controller()
export class CsrfController {
  @Get('csrf/token')
  token(@Req() req: Req, @Res({ passthrough: true }) res: Res) {
    return { token: platform.csrfToken(req, res) };
  }

  @Post('csrf')
  submit(@Body(new ZodPipe(Sku)) body: z.output<typeof Sku>) {
    return { ok: true, sku: body.sku };
  }
}

@Controller()
export class SignedController {
  @Get('signed/issue')
  issue(@Res({ passthrough: true }) res: Res) {
    platform.setSigned(res, 'sid', 'abc123');

    return {};
  }

  @Get('signed')
  signed(@Req() req: Req, @Res({ passthrough: true }) res: Res) {
    const sid = platform.readSigned(req, 'sid');

    platform.setSigned(res, 'seen', '1');

    return { sid };
  }
}

@Controller()
export class SessionController {
  @Get('session/start')
  start(@Req() req: Req) {
    platform.sessionSet(req, 'user', 'u1');

    return {};
  }

  @Get('session')
  read(@Req() req: Req) {
    return { user: platform.sessionGet(req, 'user') };
  }

  @Post('session')
  write(@Req() req: Req) {
    platform.sessionSet(req, 'views', ((platform.sessionGet(req, 'views') as number) ?? 0) + 1);

    return { ok: true };
  }
}

@Controller({ path: 'users', version: '1' })
export class VersionedUsers {
  @Get(':id')
  v1(@Param('id') id: string) {
    return { ...user(id), v: 1 };
  }

  @Get(':id')
  @Version('2')
  v2(@Param('id') id: string) {
    return { ...user(id), v: 2 };
  }
}

const Payment = z.object({ amount: z.number() });

@Controller()
export class PaymentsController {
  @Post('payments')
  @Idempotent()
  pay(@Body(new ZodPipe(Payment)) body: z.output<typeof Payment>) {
    return { id: 1, amount: body.amount };
  }
}

@Controller()
export class StreamController {
  @Sse('sse')
  events() {
    return range(0, 10).pipe(map((i) => ({ data: { i } })));
  }
}

type Upload = { size: number };

const uploaded = (body: { name?: string }, file: Upload | undefined) => {
  if (!file || typeof body.name !== 'string')
    throw new BadRequestException('file and name are required');

  return { name: body.name, size: file.size };
};

/** Multer, through FileInterceptor (Express). */
@Controller()
export class ExpressUploadController {
  @Post('upload')
  @UseInterceptors(ExpressFileInterceptor('file'))
  upload(@Body() body: { name?: string }, @UploadedFile() file?: Upload) {
    return uploaded(body, file);
  }
}

/** The Node adapter's own FileInterceptor. */
@Controller()
export class NodeUploadController {
  @Post('upload')
  @UseInterceptors(NodeFileInterceptor('file'))
  upload(@Body() body: { name?: string }, @UploadedFile() file?: Upload) {
    return uploaded(body, file);
  }
}

type MultipartFile = {
  fields: Record<string, { value?: unknown } | undefined>;
  toBuffer(): Promise<Buffer>;
};
/** @fastify/multipart, as Nest's docs suggest for Fastify. */
@Controller()
export class FastifyUploadController {
  @Post('upload')
  async upload(@Req() req: { file(): Promise<MultipartFile | undefined> }) {
    const data = await req.file();

    if (!data) throw new BadRequestException('file and name are required');

    const buffer = await data.toBuffer();

    return uploaded(
      { name: data.fields.name?.value as string | undefined },
      { size: buffer.length },
    );
  }
}
