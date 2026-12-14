import { Injectable } from 'bunavel';
import { injectClient, type ClientGrpc } from 'bunavel/microservices';
import type { Hero, Line } from '../heroes/interfaces/hero.interface';
import { HERO_SERVICE } from './api.constants';
import type { HeroServiceClient } from './interfaces/hero-service.interface';

/** Calls the gRPC hero service through a typed `ClientGrpc` service. */
@Injectable()
export class HeroesClientService {
  private readonly heroes =
    injectClient<ClientGrpc>(HERO_SERVICE).getService<HeroServiceClient>('HeroService');

  async findOne(id: number): Promise<Hero> {
    return await this.heroes.findOne({ id });
  }

  /** Collects a server-streamed reply. */
  async findAll(limit: number): Promise<Hero[]> {
    const heroes: Hero[] = [];

    for await (const hero of this.heroes.list({ limit })) heroes.push(hero);

    return heroes;
  }

  /** Streams the lines to the service and collects what it streams back. */
  async shout(texts: string[]): Promise<string[]> {
    const replies: string[] = [];
    const lines: Line[] = texts.map((text) => ({ text }));

    for await (const line of this.heroes.shout(lines)) replies.push(line.text);

    return replies;
  }
}
