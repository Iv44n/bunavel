import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Module,
  Post,
  setValidationMessageFormatter,
  type Application,
} from 'bunavel';
import { AcceptLanguageResolver, I18nModule, type I18nModuleOptions } from 'bunavel/i18n';
import { MessagePattern, RpcContext, RpcException } from 'bunavel/microservices';
import { z } from 'zod';
import { en, fr } from './fixtures/i18n';
import { closeAll, inProcessClient, startInProcess } from './fixtures/microservices-helpers';

const Body = z.object({
  name: z.string().min(3, 'errors.name_short'),
  nick: z.string().min(2),
  age: z.number().min(18),
  tags: z.array(z.string()).max(1, 'Not a key, kept as is'),
});

@Controller('/users')
class Users {
  @Post('/', { body: Body })
  create() {
    return { ok: true };
  }
}

@Controller()
class Rpc {
  @MessagePattern('create', { schema: z.object({ nick: z.string().min(2) }) })
  create() {
    return 'ok';
  }
}

const apps: Application[] = [];

afterEach(async () => {
  await closeAll();

  while (apps.length) await apps.pop()!.close();
});

async function make(options: Partial<I18nModuleOptions> = {}) {
  @Module({
    imports: [
      I18nModule.forRoot({
        fallbackLanguage: 'en',
        translations: { en, fr },
        resolvers: [new AcceptLanguageResolver()],
        validation: true,
        warnMissing: false,
        ...options,
      }),
    ],
    controllers: [Users],
  })
  class Root {}
  const app = await Bunavel.create(Root);

  apps.push(app);

  return app;
}

const invalid = { name: 'Al', nick: 'x', age: 3, tags: ['a', 'b'] };

async function issues(app: Application, lang?: string) {
  const res = await app.handle('/users', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(lang ? { 'accept-language': lang } : {}) },
    body: JSON.stringify(invalid),
  });

  expect(res.status).toBe(400);
  const body = (await res.json()) as { issues: Array<{ path: string; message: string }> };

  return Object.fromEntries(body.issues.map((i) => [i.path, i.message]));
}

describe('i18n validation messages', () => {
  test('translated in the request language: message keys, then issue codes by origin, then code', async () => {
    const app = await make();

    expect(await issues(app, 'fr-FR')).toEqual({
      name: 'Le nom est trop court (3)',
      nick: 'nick : au moins 2 caractères',
      // No French message for too_small on a number: the chain falls back to English.
      age: 'Too small',
      tags: 'Not a key, kept as is',
    });
    expect(await issues(app)).toEqual({
      name: 'The name is too short (3)',
      nick: 'nick needs at least 2 characters',
      age: 'Too small',
      tags: 'Not a key, kept as is',
    });
  });

  test('a custom key prefix; untranslated codes keep the library message', async () => {
    const app = await make({
      translations: { en: { v: { too_small: 'Short!' } } },
      validation: { keyPrefix: 'v' },
    });
    const got = await issues(app);

    expect(got.nick).toBe('Short!');
    // Not a key in this catalog, so its code answers.
    expect(got.name).toBe('Short!');
    // too_big has no message: the library's (here a custom one) stays.
    expect(got.tags).toBe('Not a key, kept as is');
  });

  test('off unless asked for; removed when the app closes', async () => {
    const plain = await make({ validation: false });

    expect((await issues(plain, 'fr')).nick).toBe(
      'Too small: expected string to have >=2 characters',
    );
    const on = await make();

    expect((await issues(on, 'fr')).nick).toBe('nick : au moins 2 caractères');
    await apps.pop()!.close();
    expect((await issues(plain, 'fr')).nick).toBe(
      'Too small: expected string to have >=2 characters',
    );
  });

  test('microservice message validation is translated too', async () => {
    @Module({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'en',
          translations: { en, fr },
          resolvers: [
            (ctx) => (ctx instanceof RpcContext ? (ctx.data as { lang?: string }).lang : undefined),
          ],
          validation: true,
        }),
      ],
      controllers: [Rpc],
    })
    class Root {}
    const { bus } = await startInProcess(Root);
    const error = await inProcessClient(bus)
      .send('create', { nick: 'x', lang: 'fr' })
      .toPromise()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RpcException);
    expect((error as RpcException).getError()).toMatchObject({
      issues: [{ path: 'nick', message: 'nick : au moins 2 caractères' }],
    });
  });

  test('setValidationMessageFormatter: the hook on its own, without i18n', async () => {
    const app = await make({ validation: false });
    const remove = setValidationMessageFormatter((issue, source) =>
      issue.path?.[0] === 'age' ? `${source}:${(issue as { code?: string }).code}` : undefined,
    );

    try {
      const got = await issues(app);

      expect(got.age).toBe('body:too_small');
      expect(got.nick).toBe('Too small: expected string to have >=2 characters');
    } finally {
      remove();
    }

    expect((await issues(app)).age).toBe('Too small: expected number to be >=18');
  });
});
