import Link from 'next/link';
import { Section, SectionIntro, h3 } from './ui';

type Item = [name: string, text: string, href: string];

const groups: { title: string; color: string; items: Item[] }[] = [
  {
    title: 'Data',
    color: 'bg-(--h-blue)',
    items: [
      ['sql', 'Postgres, MySQL and SQLite on Bun.sql', '/docs/data/sql'],
      ['drizzle', 'Drizzle ORM', '/docs/data/drizzle'],
      ['prisma', 'Prisma 7', '/docs/data/prisma'],
      ['typeorm', 'TypeORM', '/docs/data/typeorm'],
      ['mongoose', 'MongoDB models', '/docs/data/mongodb'],
      ['redis', 'Redis, caching and pub/sub on Bun.redis', '/docs/data/redis'],
    ],
  },
  {
    title: 'Security',
    color: 'bg-(--h-peach)',
    items: [
      ['auth', 'Guards, roles, policies, encryption', '/docs/security/authentication'],
      ['session', 'Signed server-side sessions', '/docs/http/session'],
      ['throttler', 'Rate limits', '/docs/security/rate-limiting'],
    ],
  },
  {
    title: 'Background work',
    color: 'bg-(--h-green)',
    items: [
      ['queue', 'BullMQ processors and typed jobs', '/docs/application/queues'],
      ['schedule', 'Cron, interval and timeout jobs', '/docs/application/task-scheduling'],
      ['workflows', 'Durable workflows in your database', '/docs/reliability/workflows'],
      ['inngest', 'Inngest functions as providers', '/docs/application/inngest'],
      ['events', 'In-process events', '/docs/application/events'],
      ['cqrs', 'Commands, queries and sagas', '/docs/recipes/cqrs'],
    ],
  },
  {
    title: 'Reliability',
    color: 'bg-(--h-pink)',
    items: [
      ['resilience', 'Retries, timeouts, circuit breakers', '/docs/reliability/resilience'],
      ['idempotency', 'Idempotency-Key handling', '/docs/reliability/idempotency-keys'],
      ['outbox', 'Transactional outbox and inbox', '/docs/reliability/transactional-outbox'],
      ['locks', 'Distributed locks', '/docs/reliability/distributed-locks'],
      ['health', 'Liveness and readiness checks', '/docs/reliability/health-checks'],
    ],
  },
  {
    title: 'Talking to other systems',
    color: 'bg-(--h-blue)',
    items: [
      [
        'microservices',
        'TCP, Redis, Kafka, NATS, RabbitMQ, MQTT, gRPC',
        '/docs/microservices/overview',
      ],
      ['graphql', 'Code-first or schema-first', '/docs/graphql/quick-start'],
      ['ws', 'WebSocket gateways', '/docs/websockets/gateways'],
      ['webhooks', 'Signed sending and receiving', '/docs/http/webhooks'],
      ['http-client', 'Outbound HTTP with retries', '/docs/application/http-client'],
    ],
  },
  {
    title: 'Application',
    color: 'bg-(--h-peach)',
    items: [
      ['config', 'Typed, validated settings', '/docs/application/configuration'],
      ['storage', 'Files in S3, R2 or MinIO', '/docs/application/file-storage'],
      ['mail', 'Resend, Postmark, React Email', '/docs/application/mail'],
      ['i18n', 'Translations with typed keys', '/docs/application/internationalization'],
      ['openapi', 'OpenAPI 3.1 from your schemas', '/docs/openapi/introduction'],
      ['logger', 'Structured logs', '/docs/application/logging'],
      ['telemetry', 'Traces and metrics', '/docs/observability/overview'],
      ['testing', 'Test modules and overrides', '/docs/fundamentals/testing'],
    ],
  },
];

export function Packages() {
  return (
    <Section id="packages">
      <SectionIntro title="One install for the rest of the backend">
        Import each feature from its own subpath, such as{' '}
        <code className="bv-mono text-[0.88em] text-(--h-ink)">bunavel/queue</code>. Third-party
        libraries are optional and load only with the subpath that uses them.
      </SectionIntro>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-2">
        {groups.map((group) => (
          <div
            key={group.title}
            className={`flex flex-col gap-[22px] rounded-[20px] p-7 ${group.color}`}
          >
            <h3 className={`${h3} text-xl`}>{group.title}</h3>
            <ul className="m-0 flex list-none flex-col gap-[11px] p-0">
              {group.items.map(([name, text, href]) => (
                <li key={name} className="flex items-baseline gap-2.5">
                  <Link
                    href={href}
                    className="bv-mono flex-[0_0_118px] text-sm text-(--h-ink) no-underline underline-offset-4 hover:underline"
                  >
                    {name}
                  </Link>
                  <span className="text-[14.5px] leading-[1.4] text-(--h-muted)">{text}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Section>
  );
}
