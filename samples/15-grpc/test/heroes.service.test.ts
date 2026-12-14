import { expect, test } from 'bun:test';
import { Test } from 'bunavel/testing';
import { HeroesModule } from '../src/heroes/heroes.module';
import { HeroesService } from '../src/heroes/heroes.service';

test('finds heroes and limits the list', async () => {
  const moduleRef = await Test.createTestingModule(HeroesModule).compile();
  const heroes = moduleRef.get(HeroesService);

  expect(heroes.findOne(1)?.name).toBe('Ada');
  expect(heroes.findOne(99)).toBeUndefined();
  expect(heroes.findAll(1)).toHaveLength(1);
  expect(heroes.findAll()).toHaveLength(3);
  await moduleRef.close();
});
