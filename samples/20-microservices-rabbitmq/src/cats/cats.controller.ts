import { Controller, inject } from 'bunavel';
import { EventPattern, MessagePattern, type RmqContext } from 'bunavel/microservices';
import { z } from 'zod';
import { CatsPatterns } from './cats.patterns';
import { CatsService } from './cats.service';
import { AdoptCatSchema, type AdoptCatDto } from './dto/adopt-cat.dto';
import { CreateCatSchema, type CreateCatDto } from './dto/create-cat.dto';

const CatId = z.number().int().positive();

/**
 * The cats service. The server consumes with `noAck: false`, so each handler acknowledges its
 * message once it is done with it. A message whose handler throws before acking stays
 * unacknowledged, holding a `prefetchCount` slot, until the channel closes; the broker then
 * delivers it again. (A message refused by its schema is nacked for you.)
 */
@Controller()
export class CatsController {
  private readonly cats = inject(CatsService);

  @MessagePattern(CatsPatterns.create, { schema: CreateCatSchema })
  create(data: CreateCatDto, ctx: RmqContext) {
    const cat = this.cats.create(data);

    ctx.ack();

    return cat;
  }

  @MessagePattern(CatsPatterns.list)
  findAll(_data: unknown, ctx: RmqContext) {
    ctx.ack();

    return this.cats.findAll();
  }

  @MessagePattern(CatsPatterns.find, { schema: CatId })
  findOne(id: number, ctx: RmqContext) {
    try {
      return this.cats.findOne(id);
    } finally {
      ctx.ack(); // a not-found reply is still an answer: don't deliver the request again
    }
  }

  @EventPattern(CatsPatterns.adopted, { schema: AdoptCatSchema })
  adopted(data: AdoptCatDto, ctx: RmqContext) {
    this.cats.adopt(data);
    ctx.ack();
  }
}
