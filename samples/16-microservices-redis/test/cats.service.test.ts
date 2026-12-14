import { expect, test } from 'bun:test';
import { NotFoundException } from 'bunavel';
import { Test } from 'bunavel/testing';
import { CatsModule } from '../src/cats/cats.module';
import { CatsService } from '../src/cats/cats.service';

// The service behind the handlers, tested without any transport.
test('creates, finds and adopts cats', async () => {
  const moduleRef = await Test.createTestingModule(CatsModule).compile();
  const cats = moduleRef.get(CatsService);
  const tom = cats.create({ name: 'Tom', age: 3 });

  expect(cats.findOne(tom.id)).toEqual(tom);
  expect(() => cats.findOne(42)).toThrow(NotFoundException);

  cats.adopt({ id: tom.id, adopter: 'Ada' });
  cats.adopt({ id: tom.id, adopter: 'Bob' }); // the first adopter keeps the cat
  expect(cats.findAll()).toEqual([{ id: 1, name: 'Tom', age: 3, adoptedBy: 'Ada' }]);
  await moduleRef.close();
});
