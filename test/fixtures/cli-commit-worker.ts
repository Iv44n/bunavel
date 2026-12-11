// Run by test/cli-recovery.test.ts in a child process.
//   commit <dir> <journal> int   a SIGINT arrives while writing: the commit still completes
//   commit <dir> <journal> kill  SIGKILL while writing: the journal is left for recovery
//   lock <root> <log>            takes the workspace lock and logs start/end around a short hold
//   generate <app> <suffix> <args…>  runs the real CLI, SIGKILLed right after the file ending
//                                    in <suffix> is written (the journal is left behind)
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../../packages/cli/src/cli';
import { withLock } from '../../packages/cli/src/utils/lock';
import { Tree } from '../../packages/cli/src/utils/tree';

const [task, dir, file, mode] = process.argv.slice(2) as [string, string, string, string?];

if (task === 'lock') {
  await withLock(dir, async () => {
    appendFileSync(file, `start ${process.pid}\n`);
    await Bun.sleep(5);
    appendFileSync(file, `end ${process.pid}\n`);
  });
} else if (task === 'generate') {
  const place = Object.getOwnPropertyDescriptor(Tree.prototype, 'place')!.value as (
    this: Tree,
    temp: string,
    path: string,
  ) => Promise<void>;

  Object.defineProperty(Tree.prototype, 'place', {
    value: async function (this: Tree, temp: string, path: string) {
      await place.call(this, temp, path);

      if (path.endsWith(file)) process.kill(process.pid, 'SIGKILL');
    },
  });
  await main(process.argv.slice(5), dir);
} else {
  class SignalledTree extends Tree {
    calls = 0;
    protected override async place(temp: string, path: string) {
      if (++this.calls === 2) process.kill(process.pid, mode === 'kill' ? 'SIGKILL' : 'SIGINT');

      await Bun.sleep(20);
      await super.place(temp, path);
    }
  }
  const tree = new SignalledTree(dir, { journal: file });

  tree.move(join(dir, 'src'), join(dir, 'apps', 'x', 'src'));
  await tree.overwrite(join(dir, 'tsconfig.json'), '{"changed":true}');
  tree.create(join(dir, 'apps', 'x', 'tsconfig.app.json'), '{}');
  tree.create(join(dir, 'new', 'file.txt'), 'x');
  await tree.commit();
  console.log('COMMITTED'); // not reached: the held SIGINT is raised again after the commit
}
