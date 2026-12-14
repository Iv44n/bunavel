import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { z } from 'zod';
import { CreateQuoteSchema } from './dto/create-quote.dto';
import { QuotesService } from './quotes.service';

const IdParams = z.object({ id: z.coerce.number().int().positive() });

@Controller('/quotes')
export class QuotesController {
  private readonly quotes = inject(QuotesService);

  @Get('/')
  findAll() {
    return this.quotes.findAll();
  }

  @Get('/:id', { params: IdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    return this.quotes.findOne(ctx.params.id);
  }

  @Post('/', { body: CreateQuoteSchema })
  create(ctx: Ctx<'/', { body: typeof CreateQuoteSchema }>) {
    ctx.status(201);

    return this.quotes.create(ctx.body);
  }
}
