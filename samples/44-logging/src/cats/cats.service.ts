import { Injectable, NotFoundException, inject, type OnModuleInit } from 'bunavel';
import { InjectLogger, Logger } from 'bunavel/logger';
import { DATABASE_URL } from '../app.constants';
import type { AdoptCat, CreateCat } from './dto/cat.dto';
import type { Cat } from './interfaces/cat.interface';

@Injectable()
export class CatsService implements OnModuleInit {
  // Context 'CatsService'.
  @InjectLogger() private readonly log!: Logger;
  // A child logger: its lines carry context 'audit' and the channel field.
  private readonly audit = inject(Logger).child({ context: 'audit', channel: 'adoptions' });
  private readonly cats = new Map<number, Cat>();
  private nextId = 1;

  private readonly databaseUrl = inject(DATABASE_URL);

  onModuleInit() {
    // The password in the URL is redacted from the message: postgres://[redacted]@localhost:5432.
    this.log.info(`using database ${this.databaseUrl}`);
  }

  create(input: CreateCat): Cat {
    const cat = { id: this.nextId++, ...input };

    this.cats.set(cat.id, cat);
    this.log.info('cat created', { catId: cat.id, name: cat.name });

    return cat;
  }

  findOne(id: number): Cat {
    const cat = this.cats.get(id);

    if (!cat) {
      this.log.debug('cat not found', { catId: id });
      throw new NotFoundException(`Cat ${id} not found`);
    }

    return cat;
  }

  adopt(id: number, input: AdoptCat): Cat {
    const cat = this.findOne(id);

    cat.adoptedBy = input.adopter.name;
    // paymentToken (by its key) and adopter.phone (by the redact path) are censored.
    this.audit.info('cat adopted', { catId: id, ...input });

    return cat;
  }
}
