-- FreedomFi cloud schema: accounts, transactions, per-user app state and SMS forwarding tokens.

create extension if not exists pgcrypto with schema extensions;

-- Profiles -------------------------------------------------------------------

create table public.profiles (
    id uuid primary key references auth.users (id) on delete cascade,
    forward_token text not null unique default encode(extensions.gen_random_bytes(24), 'hex'),
    timezone text not null default 'Africa/Nairobi' check (char_length(timezone) <= 64),
    created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "Users read their own profile"
    on public.profiles for select to authenticated
    using (id = auth.uid());

create policy "Users update their own profile"
    on public.profiles for update to authenticated
    using (id = auth.uid())
    with check (id = auth.uid());

-- Clients may only change their timezone; the forwarding token is rotated through a function.
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (timezone) on public.profiles to authenticated;

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    insert into public.profiles (id) values (new.id);
    return new;
end;
$$;

create trigger on_auth_user_created
    after insert on auth.users
    for each row execute function public.handle_new_user();

create function public.regenerate_forward_token()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    new_token text := encode(extensions.gen_random_bytes(24), 'hex');
begin
    if auth.uid() is null then
        raise exception 'Not authenticated';
    end if;
    update public.profiles set forward_token = new_token where id = auth.uid();
    return new_token;
end;
$$;

revoke execute on function public.regenerate_forward_token() from public, anon;
grant execute on function public.regenerate_forward_token() to authenticated;

-- Transactions ---------------------------------------------------------------

create table public.transactions (
    user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
    id text not null default gen_random_uuid()::text check (char_length(id) <= 100),
    name text not null check (char_length(name) between 1 and 120),
    amount numeric(14, 2) not null check (amount > 0),
    type text not null check (type in ('income', 'expense')),
    category text not null check (char_length(category) <= 60),
    date date not null,
    source text check (source in ('detected', 'recurring', 'sms')),
    ref text check (char_length(ref) <= 40),
    recurring_id text check (char_length(recurring_id) <= 100),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (user_id, id)
);

create unique index transactions_user_ref_key on public.transactions (user_id, ref) where ref is not null;
create index transactions_user_date_idx on public.transactions (user_id, date desc);

alter table public.transactions enable row level security;

create policy "Users manage their own transactions"
    on public.transactions for all to authenticated
    using (user_id = auth.uid())
    with check (user_id = auth.uid());

revoke all on public.transactions from anon;
grant select, insert, update, delete on public.transactions to authenticated;

-- Budgets, goals, recurring items and settings, stored as one document per user.

create table public.user_state (
    user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
    data jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now()
);

alter table public.user_state enable row level security;

create policy "Users manage their own state"
    on public.user_state for all to authenticated
    using (user_id = auth.uid())
    with check (user_id = auth.uid());

revoke all on public.user_state from anon;
grant select, insert, update, delete on public.user_state to authenticated;

create function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    new.updated_at := now();
    return new;
end;
$$;

create trigger transactions_touch before update on public.transactions
    for each row execute function public.touch_updated_at();
create trigger user_state_touch before update on public.user_state
    for each row execute function public.touch_updated_at();

-- New SMS transactions are pushed to open browsers.
alter publication supabase_realtime add table public.transactions;
