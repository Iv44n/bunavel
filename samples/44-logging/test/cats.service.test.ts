import { describe, expect, test } from 'bun:test';
import { Logger, LoggerModule } from 'bunavel/logger';
import { createTestLogger, testLoggerOptions } from 'bunavel/logger/testing';
import { Test } from 'bunavel/testing';
import { DATABASE_URL } from '../src/app.constants';
import { loggerOptions } from '../src/app.module';
import { CatsService } from '../src/cats/cats.service';

describe('CatsService (unit)', () => {
  test('the database URL in the startup line has its password redacted', async () => {
    // compile() runs onModuleInit, so collect the written JSON lines from the start.
    const lines: string[] = [];

    await using app = await Test.createTestingModule({
      imports: [
        LoggerModule.forRoot({
          ...testLoggerOptions(loggerOptions),
          destination: { write: (line: string) => void lines.push(line) },
        }),
      ],
      providers: [
        CatsService,
        { provide: DATABASE_URL, useValue: 'postgres://cats:s3cret@db.internal:5432/cats' },
      ],
    }).compile();

    await app.get(Logger).flush();
    const records = lines
      .join('')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const line = records.find((r) => r.msg.startsWith('using database'));

    expect(line).toMatchObject({
      level: 'info',
      context: 'CatsService',
      msg: 'using database postgres://[redacted]@db.internal:5432/cats',
      service: 'cats',
    });
  });
});

describe('a standalone logger', () => {
  test('JSON lines with the base fields, child context and errors', () => {
    const { logger, logs } = createTestLogger({ base: { service: 'cats' } });
    const jobs = logger.child('jobs');

    jobs.error('import failed', new Error('disk full'));

    const line = JSON.parse(logs.text());

    expect(line).toMatchObject({
      level: 'error',
      context: 'jobs',
      msg: 'import failed',
      service: 'cats',
      err: { type: 'Error', message: 'disk full' },
    });
  });
});
