import { Injectable } from 'bunavel';
import type { Hero } from './interfaces/hero.interface';

@Injectable()
export class HeroesService {
  private readonly heroes: Hero[] = [
    { id: 1, name: 'Ada', power: 'analysis' },
    { id: 2, name: 'Grace', power: 'compilation' },
    { id: 3, name: 'Linus', power: 'merging' },
  ];

  findOne(id: number): Hero | undefined {
    return this.heroes.find((hero) => hero.id === id);
  }

  findAll(limit = 0): Hero[] {
    return limit > 0 ? this.heroes.slice(0, limit) : [...this.heroes];
  }
}
