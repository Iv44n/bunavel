import { inject } from 'bunavel';
import { Query, Resolver } from 'bunavel/graphql';
import { Owner } from './models/owner.model';
import { OwnersService } from './owners.service';

@Resolver(() => Owner)
export class OwnersResolver {
  private readonly ownersService = inject(OwnersService);

  @Query(() => [Owner], { description: 'Every owner' })
  owners(): Owner[] {
    return this.ownersService.findAll();
  }
}
