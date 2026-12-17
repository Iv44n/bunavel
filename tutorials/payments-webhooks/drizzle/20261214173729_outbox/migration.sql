-- Custom migration (drizzle-kit generate --custom): the outbox's tables, from
-- outboxSchemaSql('postgres') in bunavel/outbox. The webhook route records each webhook id
-- in bunavel_outbox_inbox, in the same transaction as the order change.
create table if not exists "bunavel_outbox_messages_migrations" (
  version integer not null primary key,
  applied_at bigint not null
);
--> statement-breakpoint
create table if not exists "bunavel_outbox_messages" (
  seq bigint generated always as identity primary key,
  id varchar(64) not null unique,
  topic varchar(191) not null,
  message_key varchar(191),
  payload text not null,
  headers text,
  status varchar(16) not null default 'pending',
  attempts integer not null default 0,
  available_at bigint not null,
  locked_until bigint,
  locked_by varchar(64),
  last_error text,
  dead_reason varchar(16),
  created_at bigint not null,
  published_at bigint,
  failed_at bigint
);
--> statement-breakpoint
create index if not exists "bunavel_outbox_messages_due_idx" on "bunavel_outbox_messages" (available_at, seq) where status = 'pending';
--> statement-breakpoint
create index if not exists "bunavel_outbox_messages_key_idx" on "bunavel_outbox_messages" (message_key, seq) where status = 'pending' and message_key is not null;
--> statement-breakpoint
create index if not exists "bunavel_outbox_messages_published_idx" on "bunavel_outbox_messages" (published_at) where status = 'published';
--> statement-breakpoint
create index if not exists "bunavel_outbox_messages_dead_idx" on "bunavel_outbox_messages" (failed_at) where status = 'dead';
--> statement-breakpoint
create table if not exists "bunavel_outbox_inbox" (
  consumer varchar(191) not null,
  message_id varchar(64) not null,
  processed_at bigint not null,
  primary key (consumer, message_id)
);
--> statement-breakpoint
create index if not exists "bunavel_outbox_inbox_processed_idx" on "bunavel_outbox_inbox" (processed_at);
--> statement-breakpoint
insert into "bunavel_outbox_messages_migrations" (version, applied_at) values (1, (extract(epoch from clock_timestamp()) * 1000)::bigint) on conflict (version) do nothing;
