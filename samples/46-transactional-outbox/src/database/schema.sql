create table if not exists products (
  id text primary key,
  stock integer not null check (stock >= 0)
);

insert into products (id, stock) values ('book', 5), ('mug', 2) on conflict (id) do nothing;

create table if not exists orders (
  id text primary key,
  email text not null,
  item text not null references products (id),
  quantity integer not null,
  status text not null default 'placed',
  placed_at timestamptz not null default now()
);

create table if not exists shipments (
  order_id text primary key references orders (id),
  created_at timestamptz not null default now()
);
