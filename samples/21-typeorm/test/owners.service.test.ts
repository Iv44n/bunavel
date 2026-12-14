import { describe, expect, test } from 'bun:test';
import { NotFoundException } from 'bunavel';
import { Test } from 'bunavel/testing';
import { getRepositoryToken } from 'bunavel/typeorm';
import { Owner } from '../src/owners/owner.entity';
import { OwnersService } from '../src/owners/owners.service';

// No database: the repository token is provided with an in-memory fake.
describe('OwnersService (unit)', () => {
  const rows = new Map<number, Owner>([[1, { id: 1, name: 'Ada', catCount: 0, cats: [] }]]);
  const fakeRepository = {
    findOneBy: async ({ id }: { id: number }) => rows.get(id) ?? null,
    increment: async ({ id }: { id: number }) => {
      const owner = rows.get(id);

      if (owner) owner.catCount++;

      return { affected: owner ? 1 : 0 };
    },
  };

  test('finds an owner and counts an adoption', async () => {
    await using app = await Test.createTestingModule({
      providers: [OwnersService, { provide: getRepositoryToken(Owner), useValue: fakeRepository }],
    }).compile();
    const owners = app.get(OwnersService);

    await owners.addCat(1);
    expect((await owners.findOne(1)).catCount).toBe(1);
    await expect(owners.findOne(2)).rejects.toBeInstanceOf(NotFoundException);
    await expect(owners.addCat(2)).rejects.toBeInstanceOf(NotFoundException);
  });
});
