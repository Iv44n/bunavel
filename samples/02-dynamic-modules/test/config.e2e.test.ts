import { describe, expect, test } from 'bun:test';
import { Controller, Get, InjectionToken, Module, inject } from 'bunavel';
import { Test, request } from 'bunavel/testing';
import { AppModule, CONFIG_FOLDER } from '../src/app.module';
import { ConfigModule } from '../src/config/config.module';
import { ConfigService } from '../src/config/config.service';
import { GreetingModule } from '../src/greeting/greeting.module';

describe('ConfigModule.forRoot()', () => {
  test('loads the file for NODE_ENV (bun test sets "test")', async () => {
    await using app = await Test.createTestingModule(AppModule).compile();

    await request(app).get('/').expect(200, { environment: 'test', message: 'Hi, test runner!' });
    await request(app).get('/config/cacheTtl').expect(200, { cacheTtl: 0 });
    await request(app).get('/config/nope').expect(404);
  });

  test('two registrations in one app keep their own options and service', async () => {
    // Two feature modules, each importing its own local (global: false) registration.
    @Controller('storefront')
    class StorefrontController {
      private readonly config = inject(ConfigService);

      @Get('/greeting')
      greeting() {
        return { greeting: this.config.get('greeting'), env: this.config.environment };
      }
    }

    @Module({
      imports: [
        ConfigModule.forRoot({ folder: CONFIG_FOLDER, environment: 'production', global: false }),
      ],
      controllers: [StorefrontController],
    })
    class StorefrontModule {}

    @Controller('backoffice')
    class BackofficeController {
      private readonly config = inject(ConfigService);

      @Get('/greeting')
      greeting() {
        return { greeting: this.config.get('greeting'), env: this.config.environment };
      }
    }

    @Module({
      imports: [
        ConfigModule.forRoot({ folder: CONFIG_FOLDER, environment: 'development', global: false }),
      ],
      controllers: [BackofficeController],
    })
    class BackofficeModule {}

    await using app = await Test.createTestingModule({
      imports: [StorefrontModule, BackofficeModule],
    }).compile();

    await request(app)
      .get('/storefront/greeting')
      .expect(200, { greeting: 'Welcome', env: 'production' });
    await request(app)
      .get('/backoffice/greeting')
      .expect(200, { greeting: 'Hello', env: 'development' });
  });

  test('a missing file fails the boot', async () => {
    const boot = Test.createTestingModule(
      ConfigModule.forRoot({ folder: CONFIG_FOLDER, environment: 'staging' }),
    ).compile();

    await expect(boot).rejects.toThrow('No config file for "staging"');
  });

  test('global: false hides ConfigService from modules that do not import it', async () => {
    const boot = Test.createTestingModule({
      imports: [ConfigModule.forRoot({ folder: CONFIG_FOLDER, global: false }), GreetingModule],
    }).compile();

    await expect(boot).rejects.toThrow('Cannot resolve ConfigService in module GreetingModule');
  });
});

describe('ConfigModule.forRootAsync()', () => {
  const ENVIRONMENT = new InjectionToken<string>('ENVIRONMENT');

  @Module({
    providers: [{ provide: ENVIRONMENT, useFactory: async () => 'production' }],
    exports: [ENVIRONMENT],
  })
  class EnvModule {}

  test('the factory injects providers from its imports', async () => {
    await using app = await Test.createTestingModule({
      imports: [
        ConfigModule.forRootAsync({
          imports: [EnvModule],
          inject: [ENVIRONMENT],
          useFactory: (environment: string) => ({ folder: CONFIG_FOLDER, environment }),
        }),
        GreetingModule,
      ],
    }).compile();

    await request(app)
      .get('/')
      .expect(200, { environment: 'production', message: 'Welcome, customer!' });
  });
});
