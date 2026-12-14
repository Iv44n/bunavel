import { describe, expect, test } from 'bun:test';
import { CacheModule } from 'bunavel/redis';
import { Test } from 'bunavel/testing';
import { CatsRepository } from '../src/cats/cats.repository';
import { CatsService } from '../src/cats/cats.service';

describe('CatsService (unit)', () => {
  test('concurrent misses share one lookup', async () => {
    await using app = await Test.createTestingModule({
      imports: [CacheModule.forRoot()],
      providers: [CatsRepository, CatsService],
    }).compile();
    const repository = app.get(CatsRepository);
    const cats = app.get(CatsService);
    const tom = cats.create({ name: 'Tom', age: 3 });

    repository.delayMs = 20;
    const results = await Promise.all(Array.from({ length: 10 }, () => cats.findOne(tom.id)));

    expect(results).toEqual(Array.from({ length: 10 }, () => tom));
    expect(repository.loads).toBe(1);
  });
});
