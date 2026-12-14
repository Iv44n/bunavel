import { Controller, Get, UseGuards, inject, type Ctx } from 'bunavel';
import { FeatureParams } from './dto/feature.dto';
import { ApiKeyGuard } from './guards/api-key.guard';
import { SettingsService } from './settings.service';

@Controller('/settings')
export class SettingsController {
  private readonly settings = inject(SettingsService);

  @Get('/')
  @UseGuards(ApiKeyGuard)
  findAll() {
    return this.settings.publicSettings();
  }

  @Get('/features/:name', { params: FeatureParams })
  feature(ctx: Ctx<'/features/:name', { params: typeof FeatureParams }>) {
    return { feature: ctx.params.name, enabled: this.settings.isEnabled(ctx.params.name) };
  }
}
