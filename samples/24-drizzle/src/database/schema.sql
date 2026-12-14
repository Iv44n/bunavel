create table if not exists owners (
  id serial primary key,
  name text not null,
  cat_count int not null default 0
);

create table if not exists cats (
  id serial primary key,
  name text not null,
  age int not null,
  owner_id int references owners (id)
);
