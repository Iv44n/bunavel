import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Injectable,
  Module,
  UseGuards,
  inject,
  type Application,
  type CanActivate,
} from 'bunavel';
import {
  AcceptLanguageResolver,
  I18nModule,
  I18nService,
  QueryResolver,
  UseLanguage,
  UserResolver,
  runInLanguage,
  t,
} from 'bunavel/i18n';
import { MessagePattern, RpcContext } from 'bunavel/microservices';
import { connectWs } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, type WsCtx } from 'bunavel/ws';
import { closeAll, inProcessClient, startInProcess } from './fixtures/microservices-helpers';
import { listenLocal } from './fixtures/listen';

const translations = {
  en: { hi: 'Hello', job: 'Job done for {name}' },
  fr: { hi: 'Bonjour', job: 'Tâche faite pour {name}' },
  de: { hi: 'Hallo', job: 'Auftrag erledigt für {name}' },
};

@Injectable()
class Greeter {
  private readonly i18n = inject(I18nService);
  hello(): string {
    return this.i18n.t('hi');
  }
}

/** Sets ctx.user from the message, as an authentication guard would. */
class RpcAuth implements CanActivate<RpcContext> {
  canActivate(ctx: RpcContext) {
    const locale = (ctx.data as { userLocale?: string }).userLocale;

    if (locale) ctx.user = { locale } as never;

    return true;
  }
}

@Controller()
class Rpc {
  private readonly greeter = inject(Greeter);

  @MessagePattern('hello')
  @UseGuards(RpcAuth)
  async hello() {
    await Bun.sleep(1);

    return this.greeter.hello();
  }
}

const apps: Application[] = [];

afterEach(async () => {
  await closeAll();

  while (apps.length) await apps.pop()!.close();
});

const dataLang = (ctx: object) =>
  ctx instanceof RpcContext ? (ctx.data as { lang?: string }).lang : undefined;

describe('i18n call-context propagation', () => {
  test('microservice messages (in-process transport): from the payload, or the user a guard set', async () => {
    @Module({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'en',
          translations,
          resolvers: [new UserResolver(), dataLang],
        }),
      ],
      controllers: [Rpc],
      providers: [Greeter],
    })
    class Root {}
    const { bus } = await startInProcess(Root);
    const client = inProcessClient(bus);
    const answers = await Promise.all([
      client.send('hello', { lang: 'fr' }).toPromise(),
      client.send('hello', { lang: 'de' }).toPromise(),
      client.send('hello', {}).toPromise(),
      client.send('hello', { lang: 'de', userLocale: 'fr-CA' }).toPromise(),
    ]);

    expect(answers).toEqual(['Bonjour', 'Hallo', 'Hello', 'Bonjour']);
  });

  test('WebSocket messages: the upgrade request (query, Accept-Language) or the message', async () => {
    @WebSocketGateway('/g', { origin: '*' })
    class G {
      private readonly greeter = inject(Greeter);
      @SubscribeMessage('hello')
      async hello() {
        await Promise.resolve();

        return this.greeter.hello();
      }
    }
    const fromData = (ctx: object) => ((ctx as WsCtx).data as { lang?: string } | undefined)?.lang;

    @Module({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'en',
          translations,
          resolvers: [fromData, new QueryResolver(), new AcceptLanguageResolver()],
        }),
      ],
      providers: [G, Greeter],
    })
    class Root {}
    const app = await Bunavel.create(Root);

    apps.push(app);
    const url = (await listenLocal(app)).url;
    const byQuery = await connectWs(new URL('/g?lang=de', url));
    const byHeader = await connectWs(new URL('/g', url), {
      headers: { 'accept-language': 'fr-FR' },
    });

    expect(await byQuery.request('hello', {})).toBe('Hallo');
    expect(await byHeader.request('hello', {})).toBe('Bonjour');
    // Each message resolves on its own: one can ask for another language.
    expect(await byHeader.request('hello', { lang: 'de' })).toBe('Hallo');
    expect(await byHeader.request('hello', {})).toBe('Bonjour');
    await byQuery.close();
    await byHeader.close();
  });

  test('queue jobs and other work outside a call: @UseLanguage and runInLanguage', async () => {
    // A processor method, invoked outside any call as a queue worker invokes it.
    @Injectable()
    class Jobs {
      private readonly i18n = inject(I18nService);
      @UseLanguage((job: { data: { lang?: string; name: string } }) => job.data.lang)
      async process(job: { data: { lang?: string; name: string } }) {
        await Bun.sleep(1);

        return this.i18n.t('job', { args: { name: job.data.name } });
      }
    }
    @Module({
      imports: [I18nModule.forRoot({ fallbackLanguage: 'en', translations })],
      providers: [Jobs],
    })
    class Root {}
    const ctx = await Bunavel.createApplicationContext(Root);

    try {
      const jobs = ctx.get(Jobs);
      const i18n = ctx.get(I18nService);
      // Where a request adds the job, it captures its language into the job's data.
      const lang = i18n.run('fr', () => i18n.language);
      const done = await Promise.all([
        jobs.process({ data: { lang, name: 'Ada' } }),
        jobs.process({ data: { lang: 'de', name: 'Bob' } }),
        jobs.process({ data: { name: 'Cy' } }),
      ]);

      expect(done).toEqual(['Tâche faite pour Ada', 'Auftrag erledigt für Bob', 'Job done for Cy']);
      // runInLanguage nests, and reaches through awaits.
      const nested = await runInLanguage('de', async () => {
        await Bun.sleep(1);
        const inner = await runInLanguage('fr', async () => t('hi'));

        return [t('hi'), inner];
      });

      expect(nested).toEqual(['Hallo', 'Bonjour']);
      expect(t('hi')).toBe('Hello');
    } finally {
      await ctx.close();
    }
  });

  test('runInLanguage wins over the call language inside a request', async () => {
    @Controller('/')
    class C {
      private readonly i18n = inject(I18nService);
      @MessagePattern('x')
      x() {
        return [this.i18n.t('hi'), this.i18n.run('de', () => this.i18n.t('hi')), this.i18n.t('hi')];
      }
    }
    @Module({
      imports: [
        I18nModule.forRoot({ fallbackLanguage: 'en', translations, resolvers: [dataLang] }),
      ],
      controllers: [C],
    })
    class Root {}
    const { bus } = await startInProcess(Root);

    expect(await inProcessClient(bus).send('x', { lang: 'fr' }).toPromise()).toEqual([
      'Bonjour',
      'Hallo',
      'Bonjour',
    ]);
  });
});
