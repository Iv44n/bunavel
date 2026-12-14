import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { CreateOwnerDto, OwnerIdParams } from './dto/owner.dto';
import { OwnersService } from './owners.service';

@Controller('/owners')
export class OwnersController {
  private readonly owners = inject(OwnersService);

  @Post('/', { body: CreateOwnerDto })
  create(ctx: Ctx<'/', { body: typeof CreateOwnerDto }>) {
    ctx.status(201);

    return this.owners.create(ctx.body.name);
  }

  @Get('/:id', { params: OwnerIdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof OwnerIdParams }>) {
    return this.owners.findOne(ctx.params.id);
  }
}
