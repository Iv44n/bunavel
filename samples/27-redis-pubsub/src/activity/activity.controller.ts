import { Controller, Get, inject } from 'bunavel';
import { ActivityService } from './activity.service';

@Controller('/activity')
export class ActivityController {
  private readonly activity = inject(ActivityService);

  @Get('/')
  latest() {
    return this.activity.latest();
  }
}
