import { inject } from 'bunavel';
import { Query, Resolver } from 'bunavel/graphql';
import type { Owner } from './interfaces/owner.interface';
import { OwnersService } from './owners.service';

// Bound by name: `@Query()` resolves `owners` from owners.graphql's `extend type Query`.
@Resolver('Owner')
export class OwnersResolver {
  private readonly ownersService = inject(OwnersService);

  @Query()
  owners(): Owner[] {
    return this.ownersService.findAll();
  }
}
