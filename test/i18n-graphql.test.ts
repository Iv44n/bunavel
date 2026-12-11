import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, inject, type Application } from 'bunavel';
import {
  Context,
  Field,
  GraphQLModule,
  ObjectType,
  Parent,
  Query,
  ResolveField,
  Resolver,
  defineLoader,
  type GraphQLContext,
} from 'bunavel/graphql';
import { I18nModule, I18nService, t } from 'bunavel/i18n';
import { gql } from './fixtures/graphql';

const translations = {
  en: { hi: 'Hello', item: 'Item {id}' },
  fr: { hi: 'Bonjour', item: 'Article {id}' },
  de: { hi: 'Hallo', item: 'Artikel {id}' },
};

const runs = { count: 0 };
const batches: string[][] = [];

@ObjectType()
class Item {
  @Field(String) id!: string;
}

class Labels {
  // A DataLoader batch translates too: it runs under the request.
  readonly byId = defineLoader(async (ids: string[]) => {
    batches.push([...ids]);

    return ids.map((id) => t('item', { args: { id } }));
  });
}

@Resolver(() => Item)
class Items {
  private readonly i18n = inject(I18nService);
  private readonly labels = inject(Labels);

  @Query(() => String)
  first(): string {
    return this.i18n.t('hi');
  }

  @Query(() => String)
  switchToGerman(): string {
    this.i18n.setLanguage('de');

    return this.i18n.t('hi');
  }

  @Query(() => String)
  after(): string {
    return this.i18n.t('hi');
  }

  @Query(() => [Item])
  items(): Item[] {
    return ['a', 'b', 'c'].map((id) => Object.assign(new Item(), { id }));
  }

  @ResolveField(() => String)
  @Parent()
  label(item: Item): string {
    return this.i18n.t('item', { args: { id: item.id } });
  }

  @ResolveField(() => String)
  @Parent()
  @Context()
  batched(item: Item, context: GraphQLContext) {
    return context.loader(this.labels.byId).load(item.id);
  }
}

let app: Application | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  runs.count = 0;
  batches.length = 0;
});

async function make() {
  @Module({
    imports: [
      GraphQLModule.forRoot({}),
      I18nModule.forRoot({
        fallbackLanguage: 'en',
        translations,
        resolvers: [
          (ctx) => {
            runs.count++;

            return (ctx as { headers?: Headers }).headers?.get('x-lang') ?? undefined;
          },
        ],
      }),
    ],
    providers: [Items, Labels],
  })
  class Root {}
  app = await Bunavel.create(Root);

  return app;
}

describe('i18n with GraphQL', () => {
  test('the language is resolved once per request, not once per field resolver', async () => {
    const a = await make();
    const { body } = await gql(a, '{ first items { label } }', undefined, { 'x-lang': 'fr' });

    expect(body.data).toEqual({
      first: 'Bonjour',
      items: [{ label: 'Article a' }, { label: 'Article b' }, { label: 'Article c' }],
    });
    expect(runs.count).toBe(1);
  });

  test('setLanguage in one resolver covers the rest of the request, DataLoader batches included', async () => {
    const a = await make();
    const { body } = await gql(a, '{ first switchToGerman after items { batched } }', undefined, {
      'x-lang': 'fr',
    });

    expect(body.data).toEqual({
      first: 'Bonjour',
      switchToGerman: 'Hallo',
      after: 'Hallo',
      items: [{ batched: 'Artikel a' }, { batched: 'Artikel b' }, { batched: 'Artikel c' }],
    });
    expect(batches).toEqual([['a', 'b', 'c']]);
    // Another request starts over.
    expect((await gql(a, '{ after }', undefined, { 'x-lang': 'fr' })).body.data).toEqual({
      after: 'Bonjour',
    });
  });
});
