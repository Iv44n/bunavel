-- Money is stored as integer minor units (cents): never as floating point.

create table if not exists users (
  id serial primary key,
  email text not null unique,
  password_hash text not null,
  role text not null default 'customer' check (role in ('customer', 'staff')),
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  token_hash text primary key,
  user_id int not null references users (id) on delete cascade,
  expires_at timestamptz not null
);

create index if not exists sessions_expires_at_idx on sessions (expires_at);

create table if not exists products (
  id serial primary key,
  sku text not null unique,
  name text not null,
  description text not null default '',
  price_cents int not null check (price_cents >= 0),
  stock int not null default 0 check (stock >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists cart_items (
  user_id int not null references users (id) on delete cascade,
  product_id int not null references products (id),
  quantity int not null check (quantity > 0),
  primary key (user_id, product_id)
);

create table if not exists orders (
  id serial primary key,
  user_id int not null references users (id),
  status text not null check (status in ('awaiting_payment', 'paid', 'shipped', 'cancelled')),
  subtotal_cents int not null,
  shipping_cents int not null,
  total_cents int not null,
  currency text not null,
  shipping_address jsonb not null,
  carrier text,
  tracking_number text,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  shipped_at timestamptz,
  cancelled_at timestamptz
);

create index if not exists orders_user_id_idx on orders (user_id);

create table if not exists order_items (
  order_id int not null references orders (id) on delete cascade,
  product_id int not null references products (id),
  name text not null,
  unit_price_cents int not null,
  quantity int not null check (quantity > 0),
  primary key (order_id, product_id)
);

-- One payment per order, created with the provider when the customer starts paying.
create table if not exists payments (
  id serial primary key,
  order_id int not null unique references orders (id),
  provider_payment_id text not null unique,
  amount_cents int not null,
  currency text not null,
  status text not null default 'pending'
    check (status in ('pending', 'succeeded', 'failed', 'mismatch', 'refund_due')),
  checkout_url text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Every webhook that was processed, written in the same transaction as its effect.
create table if not exists payment_events (
  id serial primary key,
  webhook_id text not null,
  type text not null,
  provider_payment_id text,
  received_at timestamptz not null default now()
);
