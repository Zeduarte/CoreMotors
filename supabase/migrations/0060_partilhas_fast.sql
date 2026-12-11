-- 0060 · Partilhas → Fast no servidor (várias contas do Facebook em paralelo)
--
-- Até aqui o Fast guardava tudo no browser. Para várias contas a partilhar ao
-- mesmo tempo (um perfil do Chrome por conta) os dados passam a estar aqui:
-- qualquer perfil do Chrome vê o mesmo painel, e cada um trabalha numa conta.
--
--  fb_fast_accounts   as contas do Facebook do Fast (nome, nome no Facebook,
--                     id da conta) e o «trabalhador» que está a usá-la agora
--                     (que perfil do Chrome, o que está a fazer, quando deu
--                     sinal de vida). A palavra-passe NUNCA vem para aqui: fica
--                     na extensão do Chrome.
--  fb_fast_groups     a lista de grupos de cada conta, pela ordem da janela
--                     «Partilhar num grupo» do Facebook.
--  fb_fast_ads        os anúncios de cada conta.
--  fb_fast_runs       as execuções (a em curso de cada anúncio tem ended_at
--                     null); cada grupo tratado é acrescentado a `entries`.
--  fb_fast_joins      as adesões a grupos novos.
--  fb_fast_schedules  os horários de cada conta.
--
-- Tudo é pessoal (como nas Partilhas Low): cada utilizador só vê o seu, e só
-- com o separador «partilhas». Pode ser corrida mais de uma vez.
begin;

create table if not exists public.fb_fast_accounts (
  id             uuid primary key default gen_random_uuid(),
  profile_id     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  label          text not null check (length(trim(label)) between 1 and 60),
  email          text not null default '' check (length(email) <= 200),
  fb_name        text not null default '' check (length(fb_name) <= 100),
  fb_user_id     text check (fb_user_id ~ '^[0-9]{1,30}$'),
  position       integer not null default 0,
  groups_read_at timestamptz,
  join_keywords  text not null default '' check (length(join_keywords) <= 500),
  join_max       integer not null default 5 check (join_max between 1 and 50),
  -- O perfil do Chrome que está a trabalhar nesta conta: {chrome, title, done,
  -- total, detail, at}. Livre quando null ou sem sinal de vida há 3 minutos.
  worker         jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index if not exists fb_fast_accounts_fb_user_idx
  on public.fb_fast_accounts (profile_id, fb_user_id) where fb_user_id is not null;
create index if not exists fb_fast_accounts_profile_idx on public.fb_fast_accounts (profile_id, position);

drop trigger if exists trg_fb_fast_accounts_updated_at on public.fb_fast_accounts;
create trigger trg_fb_fast_accounts_updated_at before update on public.fb_fast_accounts
  for each row execute function public.set_updated_at();

create table if not exists public.fb_fast_groups (
  account_id  uuid not null references public.fb_fast_accounts (id) on delete cascade,
  profile_id  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  -- «nome:» + o nome normalizado (o grupo escolhe-se pelo nome na janela de partilha).
  key         text not null check (length(key) between 1 and 320),
  name        text not null check (length(trim(name)) between 1 and 300),
  url         text check (url is null or (url ~* '^https://([a-z]+\.)?facebook\.com/' and length(url) <= 500)),
  privacy     text check (privacy in ('public', 'private')),
  -- A categoria escolhida à mão (null = pelo nome).
  kind        text check (kind in ('car', 'moto', 'both', 'general', 'untyped', 'classic', 'parts', 'other')),
  position    integer not null,
  excluded    boolean not null default false,
  added_at    timestamptz,
  primary key (account_id, key)
);
create index if not exists fb_fast_groups_order_idx on public.fb_fast_groups (account_id, position);

create table if not exists public.fb_fast_ads (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references public.fb_fast_accounts (id) on delete cascade,
  profile_id  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  url         text not null check (url ~* '^https://([a-z]+\.)?facebook\.com/' and length(url) <= 1000),
  name        text not null check (length(trim(name)) between 1 and 200),
  price       numeric(12,2) check (price is null or price > 0),
  type        text not null default 'car' check (type in ('car', 'motorcycle')),
  filters     jsonb not null default '{}'::jsonb,
  batch_size  integer not null default 5 check (batch_size between 1 and 50),
  created_at  timestamptz not null default now()
);
create index if not exists fb_fast_ads_account_idx on public.fb_fast_ads (account_id, created_at);

create table if not exists public.fb_fast_runs (
  id          uuid primary key default gen_random_uuid(),
  ad_id       uuid not null references public.fb_fast_ads (id) on delete cascade,
  account_id  uuid not null references public.fb_fast_accounts (id) on delete cascade,
  profile_id  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  number      integer not null default 1 check (number > 0),
  ad_name     text not null check (length(ad_name) <= 200),
  ad_url      text not null check (length(ad_url) <= 1000),
  ad_type     text not null default 'car' check (ad_type in ('car', 'motorcycle')),
  fb_user_id  text check (fb_user_id ~ '^[0-9]{1,30}$'),
  started_at  timestamptz not null default now(),
  ended_at    timestamptz,
  -- [{groupKey, groupName, groupUrl, status, reason, postUrl?, at}]
  entries     jsonb not null default '[]'::jsonb check (jsonb_typeof(entries) = 'array')
);
-- Uma execução em curso por anúncio.
create unique index if not exists fb_fast_runs_open_idx on public.fb_fast_runs (ad_id) where ended_at is null;
create index if not exists fb_fast_runs_account_idx on public.fb_fast_runs (account_id, started_at desc);

create table if not exists public.fb_fast_joins (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references public.fb_fast_accounts (id) on delete cascade,
  profile_id  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  key         text not null check (length(key) between 1 and 220),
  name        text not null check (length(name) <= 300),
  url         text not null check (url ~* '^https://([a-z]+\.)?facebook\.com/' and length(url) <= 500),
  query       text not null default '' check (length(query) <= 80),
  status      text not null check (status in ('joined', 'requested', 'questions', 'member', 'limited', 'failed')),
  reason      text not null default '' check (length(reason) <= 1000),
  fb_user_id  text check (fb_user_id ~ '^[0-9]{1,30}$'),
  at          timestamptz not null default now()
);
create index if not exists fb_fast_joins_account_idx on public.fb_fast_joins (account_id, at desc);

create table if not exists public.fb_fast_schedules (
  id           uuid primary key default gen_random_uuid(),
  account_id   uuid not null references public.fb_fast_accounts (id) on delete cascade,
  profile_id   uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  kind         text not null check (kind in ('share', 'join')),
  ad_id        uuid references public.fb_fast_ads (id) on delete cascade,
  at           text not null check (at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  weekdays     smallint[] not null check (cardinality(weekdays) between 1 and 7),
  enabled      boolean not null default true,
  last_run_at  timestamptz,
  "limit"      integer not null default 5 check ("limit" between 1 and 50),
  check (kind = 'join' or ad_id is not null)
);
create index if not exists fb_fast_schedules_account_idx on public.fb_fast_schedules (account_id);

-- ---------------------------------------------------------------------------
-- RLS: cada um só o que é seu, e só com o separador
-- ---------------------------------------------------------------------------
alter table public.fb_fast_accounts enable row level security;
alter table public.fb_fast_groups enable row level security;
alter table public.fb_fast_ads enable row level security;
alter table public.fb_fast_runs enable row level security;
alter table public.fb_fast_joins enable row level security;
alter table public.fb_fast_schedules enable row level security;

revoke all on public.fb_fast_accounts, public.fb_fast_groups, public.fb_fast_ads,
  public.fb_fast_runs, public.fb_fast_joins, public.fb_fast_schedules from anon;
grant select, insert, update, delete on public.fb_fast_accounts, public.fb_fast_groups, public.fb_fast_ads,
  public.fb_fast_runs, public.fb_fast_joins, public.fb_fast_schedules to authenticated;

drop policy if exists "fb fast accounts: own" on public.fb_fast_accounts;
create policy "fb fast accounts: own" on public.fb_fast_accounts for all to authenticated
using (profile_id = auth.uid() and public.has_section('partilhas'))
with check (profile_id = auth.uid() and public.has_section('partilhas'));

-- Nas outras tabelas a conta (e o anúncio) têm de ser do próprio.
do $$
declare t text;
begin
  foreach t in array array['fb_fast_groups', 'fb_fast_ads', 'fb_fast_runs', 'fb_fast_joins', 'fb_fast_schedules'] loop
    execute format('drop policy if exists "%s: own" on public.%I', t, t);
    execute format($p$
      create policy "%s: own" on public.%I for all to authenticated
      using (profile_id = auth.uid() and public.has_section('partilhas'))
      with check (
        profile_id = auth.uid() and public.has_section('partilhas')
        and exists (select 1 from public.fb_fast_accounts a where a.id = account_id and a.profile_id = auth.uid())
      )$p$, t, t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Funções (correm com as permissões de quem chama: a RLS aplica-se)
-- ---------------------------------------------------------------------------

-- Acrescenta um grupo tratado à execução, sem reescrever os que lá estão
-- (o painel noutro Chrome pode estar a mexer no resto).
create or replace function public.fb_fast_append_entries(p_run uuid, p_entries jsonb)
returns void language sql security invoker set search_path = public as $$
  update public.fb_fast_runs
     set entries = entries || p_entries
   where id = p_run and jsonb_typeof(p_entries) = 'array';
$$;

-- Fica com a conta para um trabalho (partilhar, aderir, ler grupos): só se
-- estiver livre, já for deste Chrome, ou o outro Chrome não dá sinal de vida
-- há 3 minutos. Devolve true se ficou com ela. Serve também de sinal de vida.
create or replace function public.fb_fast_claim(p_account uuid, p_chrome text, p_status jsonb)
returns boolean language plpgsql security invoker set search_path = public as $$
declare ok boolean;
begin
  update public.fb_fast_accounts
     set worker = coalesce(p_status, '{}'::jsonb) || jsonb_build_object('chrome', p_chrome, 'at', now())
   where id = p_account
     and (worker is null
          or worker->>'chrome' = p_chrome
          or (worker->>'at')::timestamptz < now() - interval '3 minutes')
  returning true into ok;
  return coalesce(ok, false);
end $$;

create or replace function public.fb_fast_release(p_account uuid, p_chrome text)
returns void language sql security invoker set search_path = public as $$
  update public.fb_fast_accounts set worker = null
   where id = p_account and worker->>'chrome' = p_chrome;
$$;

-- Um horário corre num só Chrome: o primeiro a marcá-lo fica com ele.
create or replace function public.fb_fast_claim_schedule(p_schedule uuid)
returns boolean language plpgsql security invoker set search_path = public as $$
declare ok boolean;
begin
  update public.fb_fast_schedules set last_run_at = now()
   where id = p_schedule and enabled
     and (last_run_at is null or last_run_at < now() - interval '10 minutes')
  returning true into ok;
  return coalesce(ok, false);
end $$;

revoke all on function public.fb_fast_append_entries(uuid, jsonb) from public, anon;
revoke all on function public.fb_fast_claim(uuid, text, jsonb) from public, anon;
revoke all on function public.fb_fast_release(uuid, text) from public, anon;
revoke all on function public.fb_fast_claim_schedule(uuid) from public, anon;
grant execute on function public.fb_fast_append_entries(uuid, jsonb) to authenticated;
grant execute on function public.fb_fast_claim(uuid, text, jsonb) to authenticated;
grant execute on function public.fb_fast_release(uuid, text) to authenticated;
grant execute on function public.fb_fast_claim_schedule(uuid) to authenticated;

commit;
