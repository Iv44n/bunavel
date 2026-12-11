// The sample CLI with the reports module imported at boot. Prints ms from process start to a
// ready context, then (with `report`) to the report built.
import { Bunavel, Module } from 'bunavel';
import { CoreModule, Greeter } from './core.module';
import { ReportsModule, ReportsService } from './reports.module';

@Module({ imports: [CoreModule, ReportsModule] })
class AppModule {}

const ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
const ready = performance.now();

if (process.argv[2] === 'report') ctx.get(ReportsService).build();
else ctx.get(Greeter).greet('cli');

const done = performance.now();

await ctx.close();
console.log(JSON.stringify({ ready, done }));
