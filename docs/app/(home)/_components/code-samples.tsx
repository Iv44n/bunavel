import type { ReactNode } from 'react';

// The Controller, Service and Module tabs are the cats example from the docs' Overview pages. The Test
// tab is the e2e spec that `bunavel new` writes for a new app.
export const samples = [
  {
    tab: 'Controller',
    text: 'Routes are methods. The ctx type is checked against the path and the schema, so a mismatch does not compile.',
    file: 'src/cats/cats.controller.ts',
    code: `import { Controller, Get, NotFoundException, Post, inject, type Ctx } from 'bunavel';
import { CatsService } from './cats.service';
import { CreateCatDto } from './dto/create-cat.dto';

@Controller('cats')
export class CatsController {
  private readonly catsService = inject(CatsService);

  @Post('/', { body: CreateCatDto })
  create(ctx: Ctx<'/', { body: typeof CreateCatDto }>) {
    ctx.status(201);
    return this.catsService.create(ctx.body);
  }

  @Get('/:id')
  findOne(ctx: Ctx<'/:id'>) {
    const cat = this.catsService.findOne(Number(ctx.params.id));
    if (!cat) throw new NotFoundException();
    return cat;
  }
}`,
  },
  {
    tab: 'Service',
    text: 'Plain classes hold the logic. Any controller or provider can ask for one with inject().',
    file: 'src/cats/cats.service.ts',
    code: `import { Injectable } from 'bunavel';
import type { CreateCatDto } from './dto/create-cat.dto';
import type { Cat } from './interfaces/cat.interface';

@Injectable()
export class CatsService {
  private readonly cats = new Map<number, Cat>();
  private nextId = 1;

  create(input: CreateCatDto): Cat {
    const cat = { id: this.nextId++, ...input };
    this.cats.set(cat.id, cat);
    return cat;
  }

  findOne(id: number): Cat | undefined {
    return this.cats.get(id);
  }
}`,
  },
  {
    tab: 'Module',
    text: 'Modules draw the boundaries. A provider that is not exported stays private to its module.',
    file: 'src/cats/cats.module.ts',
    code: `import { Module } from 'bunavel';
import { CatsController } from './cats.controller';
import { CatsService } from './cats.service';

@Module({
  controllers: [CatsController],
  providers: [CatsService],
  exports: [CatsService],
})
export class CatsModule {}`,
  },
  {
    tab: 'Test',
    text: 'Tests send requests straight to the app, without opening a port.',
    file: 'test/app.e2e.spec.ts',
    code: `import { describe, test } from 'bun:test';
import { Test, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

describe('AppController (e2e)', () => {
  test('GET /', async () => {
    await using app = await Test.createTestingModule(AppModule).compile();
    await request(app).get('/').expect(200, 'Hello World!');
  });
});`,
  },
];

const token =
  /('(?:[^'\\]|\\.)*')|(@[A-Za-z]+)|\b(import|from|type|export|class|private|readonly|return|const|if|throw|new|typeof|async|await|using)\b/g;

/** A small highlighter for the samples above: strings, decorators and keywords. */
export function highlight(code: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;

  for (const m of code.matchAll(token)) {
    const at = m.index;

    if (at > last) out.push(code.slice(last, at));

    const cls = m[1] ? 's' : m[2] ? 'd' : 'k';

    out.push(
      <span key={at} className={cls}>
        {m[0]}
      </span>,
    );
    last = at + m[0].length;
  }

  if (last < code.length) out.push(code.slice(last));

  return out;
}
