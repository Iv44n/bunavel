import { Module } from 'bunavel';
import { AcceptLanguageResolver, FileLoader, I18nModule, QueryResolver } from 'bunavel/i18n';
import { CatsModule } from './cats/cats.module';
import { GreetingController } from './greeting/greeting.controller';

@Module({
  imports: [
    I18nModule.forRoot({
      fallbackLanguage: 'en',
      // locales/<lang>.json holds root keys; locales/<lang>/cats.yaml the keys under `cats.`.
      loader: new FileLoader({ path: `${import.meta.dir}/../locales` }),
      // ?lang=fr first, then the Accept-Language header, then English.
      resolvers: [new QueryResolver(['lang']), new AcceptLanguageResolver()],
      // Answer validation errors in the request's language.
      validation: true,
      // Every catalog key, as types: t('nope') is a compile error. Not written in production.
      typesOutputPath: `${import.meta.dir}/i18n.generated.d.ts`,
    }),
    CatsModule,
  ],
  controllers: [GreetingController],
})
export class AppModule {}
