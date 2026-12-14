import type { Names } from '../../utils/names';

/** Files of a CRUD resource, following the repo's validation convention: zod schemas in route options. */
export const resourceFiles = (n: Names) => {
  const { kebab, pascal, camel, singularPascal: S, singularKebab: s } = n;

  return {
    module: `import { Module } from 'bunavel';
import { ${pascal}Controller } from './${kebab}.controller';
import { ${pascal}Service } from './${kebab}.service';

@Module({
  controllers: [${pascal}Controller],
  providers: [${pascal}Service],
  exports: [${pascal}Service],
})
export class ${pascal}Module {}
`,
    createDto: `import { z } from 'zod';

/** The body of POST /${kebab}. Validated before the handler runs; failures answer 400. */
export const Create${S}Dto = z.object({
  name: z.string().min(1),
});

export type Create${S}Dto = z.output<typeof Create${S}Dto>;
`,
    updateDto: `import type { z } from 'zod';
import { Create${S}Dto } from './create-${s}.dto';

/** The body of PATCH /${kebab}/:id: every field optional. */
export const Update${S}Dto = Create${S}Dto.partial();

export type Update${S}Dto = z.output<typeof Update${S}Dto>;
`,
    entity: `import type { Create${S}Dto } from '../dto/create-${s}.dto';

export type ${S} = Create${S}Dto & { id: number };
`,
    service: `import { Injectable } from 'bunavel';
import type { Create${S}Dto } from './dto/create-${s}.dto';
import type { Update${S}Dto } from './dto/update-${s}.dto';
import type { ${S} } from './entities/${s}.entity';

/** In memory for now: swap the Map for SqlModule (bunavel/sql) or your database of choice. */
@Injectable()
export class ${pascal}Service {
  private readonly ${camel} = new Map<number, ${S}>();
  private nextId = 1;

  create(input: Create${S}Dto): ${S} {
    const item = { id: this.nextId++, ...input };
    this.${camel}.set(item.id, item);
    return item;
  }

  findAll(): ${S}[] {
    return [...this.${camel}.values()];
  }

  findOne(id: number): ${S} | undefined {
    return this.${camel}.get(id);
  }

  update(id: number, input: Update${S}Dto): ${S} | undefined {
    const current = this.${camel}.get(id);
    if (!current) return undefined;
    const updated = { ...current, ...input };
    this.${camel}.set(id, updated);
    return updated;
  }

  remove(id: number): boolean {
    return this.${camel}.delete(id);
  }
}
`,
    controller: `import {
  Controller,
  Delete,
  Get,
  NotFoundException,
  Patch,
  Post,
  inject,
  type Ctx,
} from 'bunavel';
import { z } from 'zod';
import { Create${S}Dto } from './dto/create-${s}.dto';
import { Update${S}Dto } from './dto/update-${s}.dto';
import { ${pascal}Service } from './${kebab}.service';

const IdParams = z.object({ id: z.coerce.number().int().positive() });

@Controller('/${kebab}')
export class ${pascal}Controller {
  private readonly ${camel}Service = inject(${pascal}Service);

  @Post('/', { body: Create${S}Dto })
  create(ctx: Ctx<'/', { body: typeof Create${S}Dto }>) {
    ctx.status(201);
    return this.${camel}Service.create(ctx.body);
  }

  @Get('/')
  findAll() {
    return this.${camel}Service.findAll();
  }

  @Get('/:id', { params: IdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    const item = this.${camel}Service.findOne(ctx.params.id);
    if (!item) throw new NotFoundException(\`${S} \${ctx.params.id} not found\`);
    return item;
  }

  @Patch('/:id', { params: IdParams, body: Update${S}Dto })
  update(ctx: Ctx<'/:id', { params: typeof IdParams; body: typeof Update${S}Dto }>) {
    const item = this.${camel}Service.update(ctx.params.id, ctx.body);
    if (!item) throw new NotFoundException(\`${S} \${ctx.params.id} not found\`);
    return item;
  }

  @Delete('/:id', { params: IdParams })
  remove(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    if (!this.${camel}Service.remove(ctx.params.id)) {
      throw new NotFoundException(\`${S} \${ctx.params.id} not found\`);
    }
    ctx.status(204);
  }
}
`,
    controllerSpec: `import { describe, expect, test } from 'bun:test';
import { Test, request } from 'bunavel/testing';
import type { ${S} } from './entities/${s}.entity';
import { ${pascal}Module } from './${kebab}.module';

describe('${pascal}Controller', () => {
  test('CRUD', async () => {
    await using app = await Test.createTestingModule(${pascal}Module).compile();
    const created = await request(app)
      .post('/${kebab}')
      .send({ name: 'First' })
      .expect(201)
      .json<${S}>();
    expect(created).toEqual({ id: 1, name: 'First' });
    await request(app).get('/${kebab}').expect(200, [created]);
    await request(app)
      .patch('/${kebab}/1')
      .send({ name: 'Renamed' })
      .expect(200, { id: 1, name: 'Renamed' });
    await request(app).post('/${kebab}').send({ name: '' }).expect(400);
    await request(app).get('/${kebab}/abc').expect(400);
    await request(app).delete('/${kebab}/1').expect(204);
    await request(app).get('/${kebab}/1').expect(404);
  });
});
`,
    serviceSpec: `import { describe, expect, test } from 'bun:test';
import { ${pascal}Service } from './${kebab}.service';

describe('${pascal}Service', () => {
  test('creates and finds', () => {
    const service = new ${pascal}Service();
    const item = service.create({ name: 'First' });
    expect(service.findOne(item.id)).toEqual(item);
    expect(service.findAll()).toHaveLength(1);
  });
});
`,
  };
};
