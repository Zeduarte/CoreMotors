-- 0065 · Partilhar remotamente (Partilhas no Facebook)
--
-- Quem partilha é a extensão do Chrome de um computador; o telemóvel não a
-- tem. «Partilhar remotamente» deixa aqui um pedido, e um computador do mesmo
-- utilizador (com o Chrome aberto e a extensão) vai buscá-lo e faz as partilhas.
--
--  fb_fast_devices  os Chromes com a extensão: quando deram sinal de vida, a
--                   conta para que trabalham (null = qualquer uma) e a chave
--                   com que a extensão pergunta se há pedidos.
--  fb_fast_remote   os pedidos: à espera → a correr → feito / falhou, ou
--                   cancelado. Um pedido que ninguém foi buscar numa hora já
--                   não corre (o computador podia estar desligado e partilhar
--                   no dia seguinte, sem ninguém contar).
--
-- A extensão não tem a sessão do backoffice, só a chave do seu Chrome:
-- `fb_fast_remote_ping` diz-lhe apenas se há um pedido (e qual o id). É a
-- página do backoffice, com a sessão do utilizador, que fica com ele e o corre.
--
-- Precisa da 0060. Pode ser corrida mais de uma vez.
begin;

create table if not exists public.fb_fast_devices (
  id           uuid primary key default gen_random_uuid(),
  profile_id   uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  chrome       text not null check (length(chrome) between 1 and 80),
  account_id   uuid references public.fb_fast_accounts (id) on delete cascade,
  key          uuid not null unique default gen_random_uuid(),
  last_seen_at timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  unique (profile_id, chrome)
);

create table if not exists public.fb_fast_remote (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references public.fb_fast_accounts (id) on delete cascade,
  profile_id  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  ad_id       uuid not null references public.fb_fast_ads (id) on delete cascade,
  status      text not null default 'pending'
              check (status in ('pending', 'running', 'done', 'failed', 'cancelled')),
  message     text not null default '' check (length(message) <= 1000),
  -- O Chrome que ficou com o pedido, e o último sinal de vida dele.
  chrome      text check (length(chrome) between 1 and 80),
  beat_at     timestamptz,
  created_at  timestamptz not null default now(),
  started_at  timestamptz,
  finished_at timestamptz
);
-- Um pedido aberto por anúncio (carregar duas vezes não partilha a dobrar).
create unique index if not exists fb_fast_remote_open_idx
  on public.fb_fast_remote (ad_id) where status in ('pending', 'running');
create index if not exists fb_fast_remote_profile_idx on public.fb_fast_remote (profile_id, created_at desc);

-- ---------------------------------------------------------------------------
-- RLS: cada um só o que é seu, e só com o separador (como na 0060)
-- ---------------------------------------------------------------------------
alter table public.fb_fast_devices enable row level security;
alter table public.fb_fast_remote enable row level security;

revoke all on public.fb_fast_devices, public.fb_fast_remote from anon;
grant select, insert, update, delete on public.fb_fast_devices, public.fb_fast_remote to authenticated;

drop policy if exists "fb_fast_devices: own" on public.fb_fast_devices;
create policy "fb_fast_devices: own" on public.fb_fast_devices for all to authenticated
using (profile_id = auth.uid() and public.has_section('partilhas'))
with check (
  profile_id = auth.uid() and public.has_section('partilhas')
  and (account_id is null
       or exists (select 1 from public.fb_fast_accounts a where a.id = account_id and a.profile_id = auth.uid()))
);

drop policy if exists "fb_fast_remote: own" on public.fb_fast_remote;
create policy "fb_fast_remote: own" on public.fb_fast_remote for all to authenticated
using (profile_id = auth.uid() and public.has_section('partilhas'))
with check (
  profile_id = auth.uid() and public.has_section('partilhas')
  and exists (select 1 from public.fb_fast_accounts a where a.id = account_id and a.profile_id = auth.uid())
);

-- ---------------------------------------------------------------------------
-- Funções da página (com as permissões de quem chama: a RLS aplica-se)
-- ---------------------------------------------------------------------------

-- Este Chrome tem a extensão pronta: regista-o e devolve a chave dele.
create or replace function public.fb_fast_device_register(p_chrome text, p_account uuid)
returns uuid language sql security invoker set search_path = public as $$
  insert into public.fb_fast_devices (chrome, account_id) values (p_chrome, p_account)
  on conflict (profile_id, chrome) do update
     set account_id = excluded.account_id, last_seen_at = now()
  returning key;
$$;

-- Pede a partilha de um anúncio. Se já houver um pedido aberto, devolve esse.
create or replace function public.fb_fast_remote_send(p_ad uuid)
returns uuid language plpgsql security invoker set search_path = public as $$
declare v_account uuid; v_id uuid;
begin
  select account_id into v_account from public.fb_fast_ads where id = p_ad;
  if v_account is null then
    raise exception 'Este anúncio já não existe.';
  end if;
  -- O que ninguém foi buscar a tempo, ou ficou a meio sem sinal de vida, não
  -- impede um pedido novo.
  update public.fb_fast_remote
     set status = 'failed', finished_at = now(),
         message = case when status = 'pending' then 'Nenhum computador foi buscar o pedido.'
                        else 'O computador deixou de responder a meio.' end
   where ad_id = p_ad
     and ((status = 'pending' and created_at <= now() - interval '1 hour')
          or (status = 'running' and beat_at <= now() - interval '3 minutes'));
  insert into public.fb_fast_remote (account_id, ad_id) values (v_account, p_ad)
  on conflict (ad_id) where status in ('pending', 'running') do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.fb_fast_remote
     where ad_id = p_ad and status in ('pending', 'running');
  end if;
  return v_id;
end $$;

-- Fica com o pedido (um só Chrome) e devolve o anúncio; null = já não é para
-- este: outro ficou com ele, foi cancelado, passou da hora, ou a conta ou este
-- Chrome estão a meio de outro trabalho.
create or replace function public.fb_fast_remote_claim(p_request uuid, p_chrome text)
returns uuid language plpgsql security invoker set search_path = public as $$
declare v_ad uuid;
begin
  update public.fb_fast_remote r
     set status = 'running', chrome = p_chrome, started_at = now(), beat_at = now()
   where r.id = p_request and r.status = 'pending'
     and r.created_at > now() - interval '1 hour'
     and not exists (
       select 1 from public.fb_fast_accounts a
        where (a.id = r.account_id or a.worker->>'chrome' = p_chrome)
          and a.profile_id = r.profile_id
          and (a.worker->>'at')::timestamptz > now() - interval '3 minutes')
  returning r.ad_id into v_ad;
  return v_ad;
end $$;

-- Sinal de vida de quem está a partilhar; devolve o estado (cancelled = parar).
create or replace function public.fb_fast_remote_beat(p_request uuid)
returns text language plpgsql security invoker set search_path = public as $$
declare v_status text;
begin
  update public.fb_fast_remote set beat_at = now()
   where id = p_request and status = 'running';
  select status into v_status from public.fb_fast_remote where id = p_request;
  return v_status;
end $$;

-- Fim: um pedido parado a meio continua «cancelled», mas guarda o que já foi.
create or replace function public.fb_fast_remote_finish(p_request uuid, p_ok boolean, p_message text)
returns void language sql security invoker set search_path = public as $$
  update public.fb_fast_remote
     set status = case when status <> 'running' then status when p_ok then 'done' else 'failed' end,
         message = left(coalesce(p_message, ''), 1000),
         finished_at = now()
   where id = p_request and chrome is not null and status in ('running', 'cancelled');
$$;

create or replace function public.fb_fast_remote_cancel(p_request uuid)
returns void language sql security invoker set search_path = public as $$
  update public.fb_fast_remote set status = 'cancelled', finished_at = now()
   where id = p_request and status in ('pending', 'running');
$$;

-- ---------------------------------------------------------------------------
-- Função da extensão (sem sessão, só com a chave do seu Chrome)
-- ---------------------------------------------------------------------------

-- Dá sinal de vida e devolve o id do pedido mais antigo que este Chrome pode
-- fazer agora (null = nenhum). Não devolve mais nada, e a chave não dá acesso a
-- mais nada.
create or replace function public.fb_fast_remote_ping(p_key uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare d public.fb_fast_devices; v_id uuid;
begin
  update public.fb_fast_devices set last_seen_at = now() where key = p_key returning * into d;
  if not found then return null; end if;
  select r.id into v_id
    from public.fb_fast_remote r
   where r.profile_id = d.profile_id and r.status = 'pending'
     and r.created_at > now() - interval '1 hour'
     and (d.account_id is null or d.account_id = r.account_id)
     and not exists (
       select 1 from public.fb_fast_accounts a
        where a.profile_id = d.profile_id
          and (a.id = r.account_id or a.worker->>'chrome' = d.chrome)
          and (a.worker->>'at')::timestamptz > now() - interval '3 minutes')
   order by r.created_at
   limit 1;
  return v_id;
end $$;

revoke all on function public.fb_fast_device_register(text, uuid) from public, anon;
revoke all on function public.fb_fast_remote_send(uuid) from public, anon;
revoke all on function public.fb_fast_remote_claim(uuid, text) from public, anon;
revoke all on function public.fb_fast_remote_beat(uuid) from public, anon;
revoke all on function public.fb_fast_remote_finish(uuid, boolean, text) from public, anon;
revoke all on function public.fb_fast_remote_cancel(uuid) from public, anon;
revoke all on function public.fb_fast_remote_ping(uuid) from public;
grant execute on function public.fb_fast_device_register(text, uuid) to authenticated;
grant execute on function public.fb_fast_remote_send(uuid) to authenticated;
grant execute on function public.fb_fast_remote_claim(uuid, text) to authenticated;
grant execute on function public.fb_fast_remote_beat(uuid) to authenticated;
grant execute on function public.fb_fast_remote_finish(uuid, boolean, text) to authenticated;
grant execute on function public.fb_fast_remote_cancel(uuid) to authenticated;
grant execute on function public.fb_fast_remote_ping(uuid) to anon, authenticated;

commit;
