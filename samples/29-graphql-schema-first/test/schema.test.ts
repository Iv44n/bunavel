import { expect, test } from 'bun:test';
import { Query, Resolver } from 'bunavel/graphql';
import { Test } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

// A resolver for a field the SDL doesn't declare: a typo can't leave a field silently unresolved.
@Resolver('Cat')
class TypoResolver {
  @Query()
  catz(): never[] {
    return [];
  }
}

test('a resolver method for a field missing from the SDL fails boot', async () => {
  const app = await Test.createTestingModule({
    imports: [AppModule],
    providers: [TypoResolver],
  }).compile();

  await expect(app.init()).rejects.toThrow(/catz/);
  await app.close();
});
