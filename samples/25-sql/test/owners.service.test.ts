import { describe, expect, test } from 'bun:test';
import { NotFoundException } from 'bunavel';
import { Test } from 'bunavel/testing';
import type { Owner } from '../src/owners/interfaces/owner.interface';
import { OwnersRepository } from '../src/owners/owners.repository';
import { OwnersService } from '../src/owners/owners.service';

// No database: the repository is provided as an in-memory fake.
describe('OwnersService (unit)', () => {
  const rows = new Map<number, Owner>([[1, { id: 1, name: 'Ada', catCount: 0 }]]);
  const fakeRepository = {
    findOne: async (id: number) => rows.get(id),
    addCat: async (id: number) => {
      const owner = rows.get(id);

      if (owner) owner.catCount++;

      return owner !== undefined;
    },
  };

  test('finds an owner and counts an adoption', async () => {
    await using app = await Test.createTestingModule({
      providers: [OwnersService, { provide: OwnersRepository, useValue: fakeRepository }],
    }).compile();
    const owners = app.get(OwnersService);

    await owners.addCat(1);
    expect((await owners.findOne(1)).catCount).toBe(1);
    await expect(owners.findOne(2)).rejects.toBeInstanceOf(NotFoundException);
    await expect(owners.addCat(2)).rejects.toBeInstanceOf(NotFoundException);
  });
});
