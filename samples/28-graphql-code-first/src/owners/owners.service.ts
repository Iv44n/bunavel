import { defineLoader } from 'bunavel/graphql';
import { Owner } from './models/owner.model';

export class OwnersService {
  private readonly owners = new Map<string, Owner>([
    ['1', { id: '1', name: 'Ada' }],
    ['2', { id: '2', name: 'Grace' }],
  ]);

  /** Every batch the loader ran, with its keys: the tests read it to prove the batching. */
  readonly batches: string[][] = [];

  /** Called once per level of a query, with every distinct owner id its resolvers asked for. */
  readonly byId = defineLoader(async (ids: string[]) => {
    this.batches.push(ids);

    return this.findMany(ids);
  });

  findAll(): Owner[] {
    return [...this.owners.values()];
  }

  findOne(id: string): Owner | undefined {
    return this.owners.get(id);
  }

  findMany(ids: readonly string[]): Array<Owner | Error> {
    return ids.map((id) => this.owners.get(id) ?? new Error(`No owner ${id}`));
  }
}
