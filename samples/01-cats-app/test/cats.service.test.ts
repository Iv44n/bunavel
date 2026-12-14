import { describe, expect, test } from 'bun:test';
import { Test } from 'bunavel/testing';
import { CatsModule } from '../src/cats/cats.module';
import { CatsService } from '../src/cats/cats.service';

describe('CatsService', () => {
  test('creates, finds, lists and removes cats', async () => {
    await using app = await Test.createTestingModule(CatsModule).compile();
    const cats = app.get(CatsService);

    const tom = cats.create({ name: 'Tom', age: 3, breed: 'Tabby' });

    cats.create({ name: 'Kitty', age: 1, breed: 'Siamese' });

    expect(tom).toEqual({ id: 1, name: 'Tom', age: 3, breed: 'Tabby' });
    expect(cats.findOne(1)).toEqual(tom);
    expect(cats.findAll()).toHaveLength(2);
    expect(cats.findAll(1)).toEqual([tom]);
    expect(cats.remove(1)).toBe(true);
    expect(cats.remove(1)).toBe(false);
    expect(cats.findOne(1)).toBeUndefined();
  });
});
