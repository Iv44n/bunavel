import { Injectable, NotFoundException } from 'bunavel';
import type { CreateQuoteDto } from './dto/create-quote.dto';
import type { Quote } from './interfaces/quote.interface';

@Injectable()
export class QuotesService {
  private readonly quotes: Quote[] = [
    { id: 1, text: 'Simplicity is prerequisite for reliability.', author: 'Edsger Dijkstra' },
    { id: 2, text: 'Make it work, make it right, make it fast.', author: 'Kent Beck' },
  ];

  findAll(): Quote[] {
    return this.quotes;
  }

  findOne(id: number): Quote {
    const quote = this.quotes.find((q) => q.id === id);

    if (!quote) throw new NotFoundException(`Quote ${id} not found`);

    return quote;
  }

  create(dto: CreateQuoteDto): Quote {
    const quote = { id: this.quotes.length + 1, ...dto };

    this.quotes.push(quote);

    return quote;
  }
}
