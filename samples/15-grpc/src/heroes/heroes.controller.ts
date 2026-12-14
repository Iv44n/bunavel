import { status } from '@grpc/grpc-js';
import { Controller, inject } from 'bunavel';
import { GrpcContext, GrpcMethod, GrpcStreamMethod, RpcException } from 'bunavel/microservices';
import { HeroesService } from './heroes.service';
import type { HeroById, Line, ListHeroesRequest } from './interfaces/hero.interface';

/** Serves `hero.HeroService` from `hero.proto`. */
@Controller()
export class HeroesController {
  private readonly heroes = inject(HeroesService);

  /** Unary. An RpcException with a gRPC status code answers with that status. */
  @GrpcMethod('HeroService', 'FindOne')
  findOne({ id }: HeroById) {
    const hero = this.heroes.findOne(id);

    if (!hero) throw new RpcException({ code: status.NOT_FOUND, message: `Hero ${id} not found` });

    return hero;
  }

  /** Server streaming: each yielded hero is written as the client reads it. */
  @GrpcMethod('HeroService', 'List')
  async *list({ limit }: ListHeroesRequest, ctx: GrpcContext) {
    for (const hero of this.heroes.findAll(limit)) {
      if (ctx.signal.aborted) return; // the client cancelled

      yield hero;
    }
  }

  /** Bidirectional: the requests arrive as an async iterable, the responses go out as yielded. */
  @GrpcStreamMethod('HeroService', 'Shout')
  async *shout(lines: AsyncIterable<Line>) {
    for await (const line of lines) yield { text: `${line.text.toUpperCase()}!` };
  }
}
