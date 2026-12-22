import { Injectable, inject } from 'bunavel';
import { SchedulerRegistry } from 'bunavel/schedule';
import type { CreateReminder } from './dto/job.dto';
import type { Reminder } from './interfaces/reminder.interface';

/** Reminders are timeouts added to the SchedulerRegistry at runtime. */
@Injectable()
export class RemindersService {
  private readonly scheduler = inject(SchedulerRegistry);
  private readonly reminders = new Map<number, Reminder>();
  private nextId = 1;

  create({ message, delayMs }: CreateReminder): Reminder {
    const id = this.nextId++;
    const name = `reminder-${id}`;
    const reminder = {
      id,
      message,
      dueAt: new Date(Date.now() + delayMs).toISOString(),
      firedAt: null,
    };

    this.reminders.set(id, reminder);
    // Registered under its name (so GET /jobs lists it), then started.
    this.scheduler.addTimeout(name, delayMs, () => this.fire(id)).start();

    return reminder;
  }

  findAll(): Reminder[] {
    return [...this.reminders.values()];
  }

  private fire(id: number) {
    const reminder = this.reminders.get(id);

    if (reminder) reminder.firedAt = new Date().toISOString();
  }
}
