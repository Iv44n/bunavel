import { Controller, Get, inject } from 'bunavel';
import { WelcomePacksRepository } from './welcome-packs.repository';

@Controller('/welcome-packs')
export class WelcomeController {
  private readonly packs = inject(WelcomePacksRepository);

  @Get('/')
  findAll() {
    return this.packs.findAll();
  }
}
