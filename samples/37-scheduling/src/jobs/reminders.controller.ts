import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { CreateReminderDto } from './dto/job.dto';
import { RemindersService } from './reminders.service';

@Controller('/reminders')
export class RemindersController {
  private readonly reminders = inject(RemindersService);

  @Get('/')
  findAll() {
    return this.reminders.findAll();
  }

  @Post('/', { body: CreateReminderDto })
  create(ctx: Ctx<'/', { body: typeof CreateReminderDto }>) {
    ctx.status(201);

    return this.reminders.create(ctx.body);
  }
}
