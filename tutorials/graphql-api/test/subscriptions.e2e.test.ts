import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { TestingModule } from 'bunavel/testing';
import { createClient, type Client } from 'graphql-ws';
import { CommentsService } from '../src/comments/comments.service';
import { PG_URL, bootApp, gql, signUp } from './support';

const ADD = 'mutation ($input: AddCommentInput!) { addComment(input: $input) { id } }';

/** CommentsService as the app builds it, kept where the test can read its PubSub. */
class WatchedCommentsService extends CommentsService {
  static current: WatchedCommentsService;

  constructor() {
    super();
    WatchedCommentsService.current = this;
  }
}

describe.skipIf(!PG_URL)('comment subscriptions (TEST_PG_URL)', () => {
  let app: TestingModule;
  let close: () => Promise<void>;
  let base: URL;
  let ada: { token: string; id: string };
  let watched: string;
  let other: string;
  const clients: Client[] = [];

  async function publish(title: string): Promise<string> {
    const created = await gql<{ createPost: { id: string } }>(
      app,
      'mutation ($input: CreatePostInput!) { createPost(input: $input) { id } }',
      { input: { title, body: 'body' } },
      ada.token,
    );
    const id = created.data!.createPost.id;

    await gql(app, 'mutation ($id: ID!) { publishPost(id: $id) { id } }', { id }, ada.token);

    return id;
  }

  /** Resolves once exactly `count` subscribers listen for new comments. */
  async function subscribers(count: number) {
    const comments = WatchedCommentsService.current;

    while (comments.pubSub.subscriberCount('commentAdded') !== count) await Bun.sleep(1);
  }

  /** A graphql-ws client, the one browsers use, signed in with `token` when given. */
  function connect(token?: string): Client {
    const client = createClient({
      url: new URL('/graphql', base).href.replace('http', 'ws'),
      connectionParams: token ? { authorization: `Bearer ${token}` } : {},
      retryAttempts: 0,
      // One socket for the client's whole life, not one per operation.
      lazy: false,
    });

    clients.push(client);

    return client;
  }

  beforeAll(async () => {
    ({ app, close } = await bootApp('subscriptions', {}, (builder) =>
      builder.overrideProvider(CommentsService).useClass(WatchedCommentsService),
    ));
    base = (await app.listen({ port: 0, hostname: '127.0.0.1' })).url;
    ada = await signUp(app, 'ada');
    watched = await publish('Watched');
    other = await publish('Other');
  });

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.dispose()));
    await close?.();
  });

  test('over WebSocket, the token in connectionParams signs the connection in', async () => {
    const result = await connect(ada.token).iterate({ query: '{ me { name } }' }).next();

    expect(result.value).toEqual({ data: { me: { name: 'ada' } } });
  });

  test('signing out stops the token on a socket that is already open', async () => {
    const { token } = await signUp(app, 'grace');
    const ws = connect(token);
    const me = () => ws.iterate({ query: '{ me { name } }' }).next();

    expect((await me()).value).toEqual({ data: { me: { name: 'grace' } } });
    await gql(app, 'mutation { signOut }', {}, token);
    // Same socket, next operation: the session is looked up again, and it is gone.
    expect((await me()).value).toMatchObject({
      errors: [{ extensions: { code: 'UNAUTHENTICATED' } }],
    });
  });

  test('over WebSocket, a subscriber gets the comments of its post only', async () => {
    const events = connect().iterate({
      query: `subscription { commentAdded(postId: "${watched}") { body author { name } } }`,
    });
    const next = events.next();

    await subscribers(1);
    await gql(app, ADD, { input: { postId: other, body: 'Elsewhere' } }, ada.token);
    await gql(app, ADD, { input: { postId: watched, body: 'Live' } }, ada.token);

    expect((await next).value).toEqual({
      data: { commentAdded: { body: 'Live', author: { name: 'ada' } } },
    });

    // Completing the subscription removes its subscriber on the server.
    await events.return?.();
    await subscribers(0);
  });

  test('subscribing to a draft or an unknown post is NOT_FOUND', async () => {
    const draft = await gql<{ createPost: { id: string } }>(
      app,
      'mutation { createPost(input: { title: "Draft", body: "body" }) { id } }',
      {},
      ada.token,
    );

    for (const postId of [draft.data!.createPost.id, '999999']) {
      const result = await connect(ada.token)
        .iterate({ query: `subscription { commentAdded(postId: "${postId}") { id } }` })
        .next();

      expect(result.value).toMatchObject({
        errors: [{ message: `Post ${postId} not found`, extensions: { code: 'NOT_FOUND' } }],
      });
    }
  });

  test('over Server-Sent Events, a plain HTTP request subscribes too', async () => {
    const res = await app.handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({
        query: `subscription { commentAdded(postId: "${watched}") { body } }`,
      }),
    });

    expect(res.headers.get('content-type')).toBe('text/event-stream');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    // Reading starts the stream; the subscription is live once it has a subscriber.
    const first = reader.read();

    await subscribers(1);
    await gql(app, ADD, { input: { postId: watched, body: 'Streamed' } }, ada.token);

    let text = decoder.decode((await first).value);

    while (!text.includes('event: next')) text += decoder.decode((await reader.read()).value);

    expect(text).toContain('event: next\ndata: {"data":{"commentAdded":{"body":"Streamed"}}}');
    // Stop reading; closing the app in afterAll ends the stream.
    void reader.cancel();
  });
});
