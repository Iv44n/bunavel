import { NotFoundException, inject } from 'bunavel';
import {
  Args,
  Context,
  ID,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
  Subscription,
  type GraphQLContext,
} from 'bunavel/graphql';
import { Owner } from '../owners/models/owner.model';
import { OwnersService } from '../owners/owners.service';
import { CatsService, type CatEvents } from './cats.service';
import { CreateCatInput, CreateCatSchema, type CreateCat } from './dto/create-cat.input';
import { Cat } from './models/cat.model';

@Resolver(() => Cat)
export class CatsResolver {
  private readonly catsService = inject(CatsService);
  private readonly ownersService = inject(OwnersService);

  @Query(() => [Cat], { description: 'Every cat' })
  cats(): Cat[] {
    return this.catsService.findAll();
  }

  @Query(() => Cat, { nullable: true })
  @Args('id', () => ID)
  cat(id: string): Cat | undefined {
    return this.catsService.findOne(id);
  }

  @Mutation(() => Cat)
  @Args('input', () => CreateCatInput, { schema: CreateCatSchema })
  createCat(input: CreateCat): Cat {
    if (!this.ownersService.findOne(input.ownerId))
      throw new NotFoundException(`Owner ${input.ownerId} not found`);

    return this.catsService.create(input);
  }

  @Mutation(() => Boolean)
  @Args('id', () => ID)
  removeCat(id: string): boolean {
    if (!this.catsService.remove(id)) throw new NotFoundException(`Cat ${id} not found`);

    return true;
  }

  // Runs once per cat; the loader turns those runs into one batch per request level.
  @ResolveField(() => Owner)
  @Parent()
  @Context()
  owner(cat: Cat, context: GraphQLContext): Promise<Owner> {
    return context.loader(this.ownersService.byId).load(cat.ownerId);
  }

  @Subscription(() => Cat, {
    description: 'Cats as they are added, optionally for one owner',
    filter: (payload: CatEvents['catAdded'], args: { ownerId?: string | null }) =>
      args.ownerId == null || payload.catAdded.ownerId === args.ownerId,
  })
  @Args('ownerId', () => ID, { nullable: true })
  catAdded(_ownerId?: string | null) {
    return this.catsService.pubSub.subscribe('catAdded');
  }
}
