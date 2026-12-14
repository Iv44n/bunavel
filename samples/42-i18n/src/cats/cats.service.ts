import { Injectable, NotFoundException, inject } from 'bunavel';
import { I18nService } from 'bunavel/i18n';
import type { CreateCat } from './dto/cat.dto';
import type { Cat } from './interfaces/cat.interface';

@Injectable()
export class CatsService {
  private readonly i18n = inject(I18nService);
  private readonly cats = new Map<number, Cat>();
  private nextId = 1;

  /** The cats with a plural summary: "No cats", "1 cat", "2 cats", in the request's language. */
  findAll() {
    const cats = [...this.cats.values()];

    return { summary: this.i18n.t('cats.count', { args: { count: cats.length } }), cats };
  }

  findOne(id: number): Cat {
    const cat = this.cats.get(id);

    if (!cat) throw new NotFoundException(this.i18n.t('cats.not_found', { args: { id } }));

    return cat;
  }

  create(input: CreateCat) {
    const cat = { id: this.nextId++, ...input };

    this.cats.set(cat.id, cat);

    return { cat, message: this.i18n.t('cats.created', { args: { name: cat.name } }) };
  }

  /** Kittens cost more. The amount is formatted as euros in the request's locale. */
  fee(id: number) {
    const cat = this.findOne(id);
    const amount = cat.age < 1 ? 120 : 75.5;

    return {
      amount,
      message: this.i18n.t('cats.fee', { args: { name: cat.name, amount } }),
    };
  }
}
