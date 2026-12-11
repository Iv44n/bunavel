// The sample CLI with the reports module loaded only by the command that needs it.
import { Bunavel, LazyModuleLoader, Module } from 'bunavel';
import { CoreModule, Greeter } from './core.module';

@Module({ imports: [CoreModule] })
class AppModule {}

const ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
const ready = performance.now();

if (process.argv[2] === 'report') {
  const { ReportsService } = await import('./reports.module');
  const reports = await ctx
    .get(LazyModuleLoader)
    .load(() => import('./reports.module').then((m) => m.ReportsModule));

  reports.get(ReportsService)!.build();
} else ctx.get(Greeter).greet('cli');

const done = performance.now();

await ctx.close();
console.log(JSON.stringify({ ready, done }));
