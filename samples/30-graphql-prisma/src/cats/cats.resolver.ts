import { NotFoundException, inject } from 'bunavel';
import {
  Args,
  Context,
  Int,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
  type GraphQLContext,
} from 'bunavel/graphql';
import { Owner } from '../owners/models/owner.model';
import { OwnersRepository } from '../owners/owners.repository';
import { CatsService } from './cats.service';
import { CreateCatInput, CreateCatSchema, type CreateCat } from './dto/create-cat.input';
import { Cat } from './models/cat.model';

@Resolver(() => Cat)
export class CatsResolver {
  private readonly catsService = inject(CatsService);
  private readonly owners = inject(OwnersRepository);

  @Query(() => [Cat])
  cats(): Promise<Cat[]> {
    return this.catsService.findAll();
  }

  @Query(() => Cat, { nullable: true })
  @Args('id', () => Int)
  cat(id: number): Promise<Cat | null> {
    return this.catsService.findOne(id);
  }

  @Mutation(() => Cat)
  @Args('input', () => CreateCatInput, { schema: CreateCatSchema })
  createCat(input: CreateCat): Promise<Cat> {
    return this.catsService.create(input);
  }

  @Mutation(() => Cat)
  @Args('catId', () => Int)
  @Args('ownerId', () => Int)
  adoptCat(catId: number, ownerId: number): Promise<Cat> {
    return this.catsService.adopt(catId, ownerId);
  }

  // One `findMany({ where: { id: { in } } })` for all the cats of a level, not one per cat.
  @ResolveField(() => Owner, { nullable: true })
  @Parent()
  @Context()
  async owner(cat: Cat, context: GraphQLContext): Promise<Owner | null> {
    if (cat.ownerId === null) return null;

    const owner = await context.loader(this.owners.byId).load(cat.ownerId);

    if (!owner) throw new NotFoundException(`Owner ${cat.ownerId} not found`);

    return owner;
  }
}
