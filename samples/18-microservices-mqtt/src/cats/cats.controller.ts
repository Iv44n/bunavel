import { Controller, inject } from 'bunavel';
import { EventPattern, MessagePattern } from 'bunavel/microservices';
import { z } from 'zod';
import { CatsPatterns } from './cats.patterns';
import { CatsService } from './cats.service';
import { AdoptCatSchema, type AdoptCatDto } from './dto/adopt-cat.dto';
import { CreateCatSchema, type CreateCatDto } from './dto/create-cat.dto';

const CatId = z.number().int().positive();

/** The cats service: message handlers answer requests, event handlers answer nothing. */
@Controller()
export class CatsController {
  private readonly cats = inject(CatsService);

  @MessagePattern(CatsPatterns.create, { schema: CreateCatSchema })
  create(data: CreateCatDto) {
    return this.cats.create(data);
  }

  @MessagePattern(CatsPatterns.list)
  findAll() {
    return this.cats.findAll();
  }

  @MessagePattern(CatsPatterns.find, { schema: CatId })
  findOne(id: number) {
    return this.cats.findOne(id);
  }

  @EventPattern(CatsPatterns.adopted, { schema: AdoptCatSchema })
  adopted(data: AdoptCatDto) {
    this.cats.adopt(data);
  }
}
