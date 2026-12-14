import { Module } from 'bunavel';
import { HTTP_CONFIG, loadHttpConfig } from './http.config';

/** The HTTP transport's settings, read once when the app starts. */
@Module({
  providers: [{ provide: HTTP_CONFIG, useFactory: () => loadHttpConfig() }],
  exports: [HTTP_CONFIG],
})
export class HttpConfigModule {}
