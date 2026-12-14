import { afterAll, beforeAll, expect, test } from 'bun:test';
import { defineLoader } from 'bunavel/graphql';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { Owner } from '../src/owners/models/owner.model';
import { OwnersService } from '../src/owners/owners.service';

// A stand-in for the data source: the same surface, different owners.
class FakeOwnersService extends OwnersService {
  override readonly byId = defineLoader((ids: string[]) =>
    ids.map((id) => ({ id, name: `Owner ${id}` })),
  );

  override findAll(): Owner[] {
    return [{ id: '1', name: 'Owner 1' }];
  }

  override findOne(id: string): Owner {
    return { id, name: `Owner ${id}` };
  }
}

let app: TestingModule;

beforeAll(async () => {
  app = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(OwnersService)
    .useClass(FakeOwnersService)
    .compile();
});

afterAll(() => app.close());

test('resolvers read owners through the overridden service', async () => {
  const res = await request(app)
    .post('/graphql')
    .send({ query: '{ owners { name } cat(id: "2") { owner { name } } }' })
    .expect(200)
    .json();

  expect(res).toEqual({
    data: { owners: [{ name: 'Owner 1' }], cat: { owner: { name: 'Owner 2' } } },
  });
});
