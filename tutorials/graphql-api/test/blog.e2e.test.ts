import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import type { TestingModule } from 'bunavel/testing';
import { UsersRepository } from '../src/users/users.repository';
import { PG_URL, bootApp, gql, signUp } from './support';

type Feed = {
  feed: {
    edges: Array<{ cursor: string; node: { title: string } }>;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
};

const CREATE = 'mutation ($input: CreatePostInput!) { createPost(input: $input) { id } }';
const PUBLISH = 'mutation ($id: ID!) { publishPost(id: $id) { id publishedAt } }';
const FEED = `query ($first: Int, $after: String) {
  feed(first: $first, after: $after) {
    edges { cursor node { title } }
    pageInfo { hasNextPage endCursor }
  }
}`;

/** Records the ids of every batch of users the author loaders ask for. */
class CountingUsersRepository extends UsersRepository {
  static readonly batches: number[][] = [];

  override findByIds(ids: readonly number[]) {
    CountingUsersRepository.batches.push([...ids]);

    return super.findByIds(ids);
  }
}

describe.skipIf(!PG_URL)('blog API on Postgres (TEST_PG_URL)', () => {
  let app: TestingModule;
  let close: () => Promise<void>;
  let ada: { token: string; id: string };
  let bob: { token: string; id: string };

  async function draft(token: string, title: string): Promise<string> {
    const res = await gql<{ createPost: { id: string } }>(
      app,
      CREATE,
      { input: { title, body: `${title} body` } },
      token,
    );

    return res.data!.createPost.id;
  }

  beforeAll(async () => {
    ({ app, close } = await bootApp('blog', {}, (builder) =>
      builder.overrideProvider(UsersRepository).useClass(CountingUsersRepository),
    ));
    ada = await signUp(app, 'ada');
    bob = await signUp(app, 'bob');
  });

  afterAll(() => close?.());

  describe('accounts', () => {
    test('a token from signUp identifies the user', async () => {
      expect((await gql(app, '{ me { id name } }', {}, ada.token)).data).toEqual({
        me: { id: ada.id, name: 'ada' },
      });
    });

    test('a second account with the same email is a CONFLICT', async () => {
      const res = await gql(
        app,
        'mutation { signUp(input: { email: "ADA@example.com", name: "x", password: "12345678" }) { token } }',
      );

      expect(res.errors?.[0]?.extensions?.code).toBe('CONFLICT');
    });

    test('signIn refuses a wrong password and accepts the right one', async () => {
      const sign = (password: string) =>
        gql<{ signIn: { token: string } }>(
          app,
          'mutation ($input: SignInInput!) { signIn(input: $input) { token } }',
          { input: { email: 'bob@example.com', password } },
        );

      expect((await sign('wrong password')).errors?.[0]).toMatchObject({
        message: 'Wrong email or password',
        extensions: { code: 'UNAUTHENTICATED' },
      });
      expect((await sign('correct horse battery')).data?.signIn.token).toBeString();
    });

    test('without a token, or with a made-up one, me is UNAUTHENTICATED', async () => {
      expect((await gql(app, '{ me { id } }')).errors?.[0]?.extensions?.code).toBe(
        'UNAUTHENTICATED',
      );
      expect((await gql(app, '{ me { id } }', {}, 'made-up')).errors?.[0]?.extensions?.code).toBe(
        'UNAUTHENTICATED',
      );
    });

    test('an expired session is UNAUTHENTICATED', async () => {
      const { token } = await signUp(app, 'erin');
      const db = new SQL(process.env.DATABASE_URL!);

      try {
        await db`update sessions set expires_at = now() - interval '1 second'
          where user_id = (select id from users where email = 'erin@example.com')`;
      } finally {
        await db.close();
      }

      expect((await gql(app, '{ me { id } }', {}, token)).errors?.[0]?.extensions?.code).toBe(
        'UNAUTHENTICATED',
      );
    });

    test('signOut revokes the token it was sent with', async () => {
      const { token } = await signUp(app, 'carol');

      expect((await gql(app, 'mutation { signOut }', {}, token)).data).toEqual({ signOut: true });
      expect((await gql(app, '{ me { id } }', {}, token)).errors?.[0]?.extensions?.code).toBe(
        'UNAUTHENTICATED',
      );
    });
  });

  describe('drafts', () => {
    test('a draft is visible to its author only, and stays out of the feed', async () => {
      const id = await draft(ada.token, 'Secret draft');
      const query = 'query ($id: ID!) { post(id: $id) { title publishedAt } }';

      expect((await gql(app, query, { id }, ada.token)).data).toEqual({
        post: { title: 'Secret draft', publishedAt: null },
      });
      expect((await gql(app, query, { id })).data).toEqual({ post: null });
      expect((await gql(app, query, { id }, bob.token)).data).toEqual({ post: null });
      expect((await gql(app, '{ myDrafts { title } }', {}, ada.token)).data).toEqual({
        myDrafts: [{ title: 'Secret draft' }],
      });

      const feed = await gql<Feed>(app, FEED, { first: 50 });

      expect(feed.data!.feed.edges.map((e) => e.node.title)).not.toContain('Secret draft');
    });

    test('writing needs a signed-in user, and the input is validated', async () => {
      const anonymous = await gql(app, CREATE, { input: { title: 'x', body: 'y' } });

      expect(anonymous.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED');

      const blank = await gql(app, CREATE, { input: { title: '   ', body: 'y' } }, ada.token);

      expect(blank.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
    });

    test('only the author can publish a draft', async () => {
      const id = await draft(ada.token, 'Mine');
      const stolen = await gql(app, PUBLISH, { id }, bob.token);

      expect(stolen.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');

      const res = await gql<{ publishPost: { publishedAt: string } }>(
        app,
        PUBLISH,
        { id },
        ada.token,
      );

      expect(Date.parse(res.data!.publishPost.publishedAt)).toBeGreaterThan(0);
      // Published once: a second publish finds no draft.
      expect((await gql(app, PUBLISH, { id }, ada.token)).errors?.[0]?.extensions?.code).toBe(
        'NOT_FOUND',
      );
    });
  });

  describe('the feed', () => {
    test('pages through published posts, newest first, with cursors', async () => {
      for (const title of ['First', 'Second', 'Third']) {
        await gql(app, PUBLISH, { id: await draft(bob.token, title) }, bob.token);
      }

      const page1 = (await gql<Feed>(app, FEED, { first: 2 })).data!.feed;

      expect(page1.edges.map((e) => e.node.title)).toEqual(['Third', 'Second']);
      expect(page1.pageInfo).toEqual({ hasNextPage: true, endCursor: page1.edges[1]!.cursor });

      const page2 = (await gql<Feed>(app, FEED, { first: 2, after: page1.pageInfo.endCursor }))
        .data!.feed;

      // 'Mine' was published by the test above, before these three.
      expect(page2.edges.map((e) => e.node.title)).toEqual(['First', 'Mine']);
      expect(page2.pageInfo.hasNextPage).toBe(false);
    });

    test('a forged cursor or a page size out of range is BAD_USER_INPUT', async () => {
      const forged = await gql(app, FEED, { after: 'bm90IGEgY3Vyc29y' });
      const huge = await gql(app, FEED, { first: 1000 });

      expect(forged.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
      expect(huge.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
    });

    test('a cursor edited to carry an id too large for the column is BAD_USER_INPUT', async () => {
      const page = await gql<Feed>(app, FEED, { first: 1 });
      const [time] = Buffer.from(page.data!.feed.pageInfo.endCursor!, 'base64url')
        .toString()
        .split(':');
      const tampered = Buffer.from(`${time}:99999999999`).toString('base64url');
      const res = await gql(app, FEED, { after: tampered });

      expect(res.data).toBeNull();
      expect(res.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
    });
  });

  describe('comments', () => {
    test('signed-in users comment on published posts; authors load in one batch', async () => {
      const id = await draft(ada.token, 'Discuss');

      await gql(app, PUBLISH, { id }, ada.token);

      const add = 'mutation ($input: AddCommentInput!) { addComment(input: $input) { body } }';

      await gql(app, add, { input: { postId: id, body: 'Great post' } }, bob.token);
      await gql(app, add, { input: { postId: id, body: '  Thanks!  ' } }, ada.token);

      // The loader turns every author on a level of the query into one query.
      const batches = CountingUsersRepository.batches;

      batches.length = 0;

      const res = await gql(
        app,
        'query ($id: ID!) { post(id: $id) { author { name } comments { body author { name } } } }',
        { id },
      );

      expect(res.data).toEqual({
        post: {
          author: { name: 'ada' },
          comments: [
            { body: 'Great post', author: { name: 'bob' } },
            { body: 'Thanks!', author: { name: 'ada' } },
          ],
        },
      });
      // One query per level: the post's author, then the comment authors. ada is cached by then,
      // so the second batch asks only for bob.
      expect(batches).toEqual([[Number(ada.id)], [Number(bob.id)]]);

      const capped = await gql(
        app,
        'query ($id: ID!) { post(id: $id) { comments(first: 1) { body } } }',
        {
          id,
        },
      );

      expect(capped.data).toEqual({ post: { comments: [{ body: 'Great post' }] } });
    });

    test('a draft takes no comments, and anonymous users cannot comment', async () => {
      const id = await draft(ada.token, 'Not yet');
      const add = 'mutation ($input: AddCommentInput!) { addComment(input: $input) { id } }';
      const onDraft = await gql(app, add, { input: { postId: id, body: 'hi' } }, ada.token);
      const anonymous = await gql(app, add, { input: { postId: id, body: 'hi' } });

      expect(onDraft.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');
      expect(anonymous.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED');
    });
  });
});
