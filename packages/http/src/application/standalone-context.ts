import { ApplicationContext } from './application-context';

/**
 * The app without a server, for scripts, one-off jobs, migrations, CLI commands and workers:
 * every provider, every lifecycle hook, and modules that work in the background (queue
 * workers, schedules, workflow workers, outbox relays, webhook dispatchers, microservice
 * clients, Inngest Connect) running until close(), which drains them as it would an HTTP app.
 * Lookups (get(), resolve(), select()) and close() are the application's.
 *
 *   await using ctx = await Bunavel.createApplicationContext(AppModule);
 *   await ctx.get(ReportService).sendDaily();
 *   // close() runs as the block ends
 *
 * Built by `Bunavel.createApplicationContext()`.
 */
export class StandaloneApplicationContext extends ApplicationContext {}
