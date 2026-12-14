import { NotFoundException, inject } from 'bunavel';
import {
  Args,
  Context,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
  Subscription,
  type GraphQLContext,
} from 'bunavel/graphql';
import type { Owner } from '../owners/interfaces/owner.interface';
import { OwnersService } from '../owners/owners.service';
import { CatsService, type CatEvents } from './cats.service';
import { CreateCatArgs } from './dto/create-cat.schema';
import type { Cat } from './interfaces/cat.interface';

// No types here: every field's type comes from cats.graphql, matched by name.
@Resolver('Cat')
export class CatsResolver {
  private readonly catsService = inject(CatsService);
  private readonly ownersService = inject(OwnersService);

  @Query()
  cats(): Cat[] {
    return this.catsService.findAll();
  }

  @Query('cat')
  @Args('id')
  findOne(id: string): Cat | undefined {
    return this.catsService.findOne(id);
  }

  // Returns cats and owners; the `resolvers.Node.__resolveType` in app.module.ts tells them apart.
  @Query()
  @Args('term')
  search(term: string): Array<Cat | Owner> {
    const needle = term.toLowerCase();

    return [...this.catsService.search(needle), ...this.ownersService.search(needle)];
  }

  @Mutation()
  @Args({ schema: CreateCatArgs })
  createCat({ input }: CreateCatArgs): Cat {
    if (!this.ownersService.findOne(input.ownerId))
      throw new NotFoundException(`Owner ${input.ownerId} not found`);

    return this.catsService.create(input);
  }

  @Mutation()
  @Args('id')
  removeCat(id: string): boolean {
    if (!this.catsService.remove(id)) throw new NotFoundException(`Cat ${id} not found`);

    return true;
  }

  @ResolveField()
  @Parent()
  humanAge(cat: Cat): number {
    return cat.age * 7;
  }

  // Runs once per cat; the loader turns those runs into one batch per request level.
  @ResolveField()
  @Parent()
  @Context()
  owner(cat: Cat, context: GraphQLContext): Promise<Owner> {
    return context.loader(this.ownersService.byId).load(cat.ownerId);
  }

  @Subscription('catAdded', {
    filter: (payload: CatEvents['catAdded'], args: { ownerId?: string | null }) =>
      args.ownerId == null || payload.catAdded.ownerId === args.ownerId,
  })
  catAdded() {
    return this.catsService.pubSub.subscribe('catAdded');
  }
}
