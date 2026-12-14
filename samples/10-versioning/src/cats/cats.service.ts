import { Injectable } from 'bunavel';
import type { Cat } from './interfaces/cat.interface';

@Injectable()
export class CatsService {
  private readonly cats: Cat[] = [
    { id: 1, name: 'Tom', breed: 'Tabby' },
    { id: 2, name: 'Kitty', breed: 'Siamese' },
    { id: 3, name: 'Felix', breed: 'Tuxedo' },
  ];

  findAll(): Cat[] {
    return this.cats;
  }

  findOne(id: number): Cat | undefined {
    return this.cats.find((cat) => cat.id === id);
  }
}
