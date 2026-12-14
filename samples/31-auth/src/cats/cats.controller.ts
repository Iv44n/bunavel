import { Controller, Delete, Get, NotFoundException, Patch, Post, inject, type Ctx } from 'bunavel';
import { Gate, Public, Roles } from 'bunavel/auth';
import { CatsService } from './cats.service';
import { CatBody, CatParams } from './dto/cat.dto';
import type { Cat } from './interfaces/cat.interface';

type WithId = { params: typeof CatParams };

@Controller('/cats')
export class CatsController {
  private readonly cats = inject(CatsService);
  private readonly gate = inject(Gate);

  // Anyone may list. The user is still resolved, so a signed-in visitor sees which are theirs.
  @Get('/')
  @Public()
  findAll(ctx: Ctx<'/'>) {
    return this.cats.findAll().map((cat) => ({ ...cat, mine: cat.ownerId === ctx.user?.id }));
  }

  // Behind the global AuthGuard: 401 without a session, so ctx.user is set here.
  @Post('/', { body: CatBody })
  create(ctx: Ctx<'/', { body: typeof CatBody }>) {
    ctx.status(201);

    return this.cats.create(ctx.body.name, ctx.user!.id);
  }

  // The cat policy: its owner, or an admin through the policy's before().
  @Patch('/:id', { params: CatParams, body: CatBody })
  async rename(ctx: Ctx<'/:id', WithId & { body: typeof CatBody }>) {
    const cat = this.find(ctx.params.id);

    await this.gate.authorize(ctx, 'cat.update', cat);

    return this.cats.rename(cat, ctx.body.name);
  }

  @Delete('/:id', { params: CatParams })
  async remove(ctx: Ctx<'/:id', WithId>) {
    await this.gate.authorize(ctx, 'cat.remove', this.find(ctx.params.id));
    this.cats.remove(ctx.params.id);
    ctx.status(204);
  }

  // A role, whatever the resource: 403 for anyone but an admin.
  @Delete('/')
  @Roles('admin')
  removeAll(ctx: Ctx<'/'>) {
    for (const cat of this.cats.findAll()) this.cats.remove(cat.id);

    ctx.status(204);
  }

  private find(id: number): Cat {
    const cat = this.cats.findOne(id);

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    return cat;
  }
}
