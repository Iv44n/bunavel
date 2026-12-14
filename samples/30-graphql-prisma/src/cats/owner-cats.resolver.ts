import { inject } from 'bunavel';
import { Context, Parent, ResolveField, Resolver, type GraphQLContext } from 'bunavel/graphql';
import { Owner } from '../owners/models/owner.model';
import { CatsService } from './cats.service';
import { Cat } from './models/cat.model';

/**
 * Adds `Owner.cats` from the cats module, so the owners module doesn't depend on cats. A second
 * resolver class for a type is fine: its fields are merged into the type.
 */
@Resolver(() => Owner)
export class OwnerCatsResolver {
  private readonly catsService = inject(CatsService);

  @ResolveField(() => [Cat])
  @Parent()
  @Context()
  cats(owner: Owner, context: GraphQLContext): Promise<Cat[]> {
    return context.loader(this.catsService.byOwner).load(owner.id);
  }
}
