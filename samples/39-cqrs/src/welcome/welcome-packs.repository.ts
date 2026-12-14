import { Injectable } from 'bunavel';
import type { WelcomePack } from './interfaces/welcome-pack.interface';

@Injectable()
export class WelcomePacksRepository {
  private readonly packs: WelcomePack[] = [];

  add(pack: WelcomePack) {
    this.packs.push(pack);
  }

  findAll(): WelcomePack[] {
    return [...this.packs];
  }
}
