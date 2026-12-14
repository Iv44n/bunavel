import type { GrpcMetadata, ReplyStream } from 'bunavel/microservices';
import type {
  Hero,
  HeroById,
  Line,
  ListHeroesRequest,
} from '../../heroes/interfaces/hero.interface';

/**
 * `hero.HeroService` as the client sees it: each method takes the request (or an iterable of
 * requests) and returns a ReplyStream. Await unary calls; iterate streamed ones.
 */
export interface HeroServiceClient {
  findOne(request: HeroById, metadata?: GrpcMetadata): ReplyStream<Hero>;
  list(request: ListHeroesRequest): ReplyStream<Hero>;
  shout(requests: Iterable<Line> | AsyncIterable<Line>): ReplyStream<Line>;
}
