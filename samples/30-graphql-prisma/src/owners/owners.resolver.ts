import { inject } from 'bunavel';
import { Args, Mutation, Query, Resolver } from 'bunavel/graphql';
import { z } from 'zod';
import { Owner } from './models/owner.model';
import { OwnersRepository } from './owners.repository';

@Resolver(() => Owner)
export class OwnersResolver {
  private readonly ownersRepository = inject(OwnersRepository);

  @Query(() => [Owner])
  owners(): Promise<Owner[]> {
    return this.ownersRepository.findAll();
  }

  // A duplicate name is Prisma's P2002, answered as a CONFLICT error.
  @Mutation(() => Owner)
  @Args('name', () => String, { schema: z.string().trim().min(1) })
  createOwner(name: string): Promise<Owner> {
    return this.ownersRepository.create(name);
  }
}
