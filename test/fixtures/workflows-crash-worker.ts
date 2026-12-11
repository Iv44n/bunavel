import { appendFileSync } from 'node:fs';
import { SQL } from 'bun';
import { Bunavel, Module } from 'bunavel';
import {
  Workflow,
  WorkflowClient,
  WorkflowsModule,
  type WorkflowContext,
  type WorkflowRunner,
} from 'bunavel/workflows';

/*
 * A worker process for the crash test: WF_DB (a Bun.sql URL), WF_LOG (a file each step appends
 * to), WF_HANG=1 (the second step never ends, so the test can kill -9 the process mid-step),
 * WF_START=1 (start the instance first). Prints DONE <output> once the instance completes.
 */
const log = (line: string) => appendFileSync(process.env.WF_LOG!, `${line}\n`);

@Workflow('crash-me')
class CrashMe implements WorkflowRunner<void, string> {
  async run(ctx: WorkflowContext) {
    await ctx.step('one', () => log('one'));
    await ctx.step('two', async () => {
      log('two-start');

      if (process.env.WF_HANG === '1') await new Promise(() => {});
    });
    await ctx.sleep('rest', 50);

    return ctx.step('three', () => {
      log('three');

      return 'finished';
    });
  }
}

@Module({
  imports: [
    WorkflowsModule.forRoot({
      store: { sql: new SQL(process.env.WF_DB!), tablePrefix: process.env.WF_PREFIX },
      worker: { leaseDuration: '1s', pollInterval: 50 },
      logger: { debug() {}, warn() {}, error: (m, e) => console.error(m, e) },
    }),
  ],
  providers: [CrashMe],
})
class AppModule {}

const app = await Bunavel.create(AppModule);

await app.init();
const client = app.get(WorkflowClient);

if (process.env.WF_START === '1') await client.start(CrashMe, undefined, { id: 'crash-1' });

console.log('READY');
const output = await client.result('crash-1');

console.log(`DONE ${output}`);
await app.close();
