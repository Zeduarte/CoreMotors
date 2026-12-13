-- Oficina com Veículos, Material e Horas.
--
-- 1. `workshop_visits`: cada entrada de uma viatura na oficina, com o motivo:
--      sale     → para venda no stand (sai quando é dada como preparada);
--      warranty → garantia (normalmente uma viatura já vendida, que continua
--                 «Vendida»; ou uma que nunca esteve no site);
--      external → reparação externa (a viatura é de um cliente e só existe na
--                 oficina).
--    Uma entrada aberta (`left_at` vazio) quer dizer que a viatura está na
--    oficina agora. As fechadas são o histórico.
--
-- 2. `partners` (parceiros) e `workshop_materials`: o material comprado, sempre
--    com o parceiro onde foi buscado, e associado a uma viatura ou à oficina
--    (material da oficina, do stand, produtos de limpeza…). O material de uma
--    viatura também fica nos custos dela (`vehicle_costs.material_id`), para
--    contar nas margens; mudar ou apagar o material muda ou apaga esse custo.
--
-- 3. Fotografias: quem tem a Oficina pode juntar e apagar as fotografias das
--    viaturas que estão na oficina (estado «Na oficina»).
--
-- Pode correr-se mais do que uma vez.
begin;

-- ---------------------------------------------------------------------------
-- 1. Entradas na oficina
-- ---------------------------------------------------------------------------
create table if not exists public.workshop_visits (
  id              uuid primary key default gen_random_uuid(),
  car_id          uuid not null references public.cars(id) on delete cascade,
  purpose         text not null default 'sale' check (purpose in ('sale', 'warranty', 'external')),
  -- O estado da viatura quando entrou (ex.: «sold» numa garantia).
  previous_status text,
  entered_at      timestamptz not null default now(),
  left_at         timestamptz,
  created_by      uuid default auth.uid() references public.profiles(id) on delete set null
);
create index if not exists workshop_visits_car_idx on public.workshop_visits(car_id, entered_at desc);
-- Uma viatura só tem uma entrada aberta de cada vez.
create unique index if not exists workshop_visits_open_idx on public.workshop_visits(car_id) where left_at is null;

alter table public.workshop_visits enable row level security;
revoke all on public.workshop_visits from anon;
grant select on public.workshop_visits to authenticated;
-- Só se escreve pelas funções abaixo (SECURITY DEFINER).
drop policy if exists "visits: read" on public.workshop_visits;
create policy "visits: read" on public.workshop_visits for select to authenticated
using ((public.has_section('oficina') or public.has_section('carros')) and public.car_type_allowed(car_id));

-- As viaturas que já estão na oficina entram como «para venda».
insert into public.workshop_visits (car_id, purpose, entered_at, created_by)
select c.id, 'sale', c.updated_at, c.created_by from public.cars c
 where c.status = 'workshop'
   and not exists (select 1 from public.workshop_visits v where v.car_id = c.id);

-- Abre e fecha as entradas sozinho quando o estado muda (oficina, WhatsApp,
-- MCP, ficha da viatura). O motivo vem de quem chamou (`app.workshop_purpose`);
-- sem ele, é para venda.
create or replace function public.track_workshop_visits()
returns trigger language plpgsql security definer set search_path = public as $$
declare p text := coalesce(nullif(current_setting('app.workshop_purpose', true), ''), 'sale');
begin
  if tg_op = 'INSERT' then
    if new.status = 'workshop' then
      insert into public.workshop_visits (car_id, purpose, created_by) values (new.id, p, auth.uid())
      on conflict do nothing;
    end if;
    return null;
  end if;
  if new.status = 'workshop' and old.status <> 'workshop' then
    if not exists (select 1 from public.workshop_visits where car_id = new.id and left_at is null) then
      insert into public.workshop_visits (car_id, purpose, previous_status, created_by)
      values (new.id, p, old.status::text, auth.uid());
    end if;
  elsif old.status = 'workshop' and new.status <> 'workshop' then
    update public.workshop_visits set left_at = now() where car_id = new.id and left_at is null;
  end if;
  return null;
end $$;
revoke all on function public.track_workshop_visits() from public, anon, authenticated;
drop trigger if exists track_workshop_visits on public.cars;
create trigger track_workshop_visits after insert or update of status on public.cars
for each row execute function public.track_workshop_visits();

-- A viatura está na oficina agora?
create or replace function public.car_in_workshop(car uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.workshop_visits where car_id = car and left_at is null);
$$;
revoke all on function public.car_in_workshop(uuid) from public, anon;
grant execute on function public.car_in_workshop(uuid) to authenticated, service_role;

-- Viatura nova na oficina, com o motivo.
create or replace function public.workshop_intake_new(vehicle_name text, plate text, selected_type text, purpose text)
returns uuid language plpgsql security definer set search_path = public as $$
declare result uuid;
begin
  if purpose is null or purpose not in ('sale', 'warranty', 'external') then raise exception 'Motivo inválido'; end if;
  perform set_config('app.workshop_purpose', purpose, true);
  result := public.create_workshop_intake_for_type(vehicle_name, plate, selected_type);
  perform set_config('app.workshop_purpose', '', true);
  -- Se a entrada já existia (gatilho por aplicar), fica com o motivo certo.
  update public.workshop_visits set purpose = workshop_intake_new.purpose
   where car_id = result and left_at is null;
  return result;
end $$;
revoke all on function public.workshop_intake_new(text, text, text, text) from public, anon;
grant execute on function public.workshop_intake_new(text, text, text, text) to authenticated;

-- Uma viatura que já existe volta à oficina: uma vendida em garantia (continua
-- «Vendida»), uma reparação externa que regressa, ou uma do stand em rascunho
-- ou preparada que precisa de mais trabalho.
create or replace function public.workshop_intake_existing(vehicle uuid, purpose text)
returns void language plpgsql security definer set search_path = public as $$
declare cur public.car_status; vtype text;
begin
  if not public.has_section('oficina') then raise exception 'Sem permissão'; end if;
  if purpose is null or purpose not in ('sale', 'warranty', 'external') then raise exception 'Motivo inválido'; end if;
  select status, vehicle_type into cur, vtype from public.cars where id = vehicle for update;
  if not found then raise exception 'Viatura não encontrada'; end if;
  if not public.has_vehicle_type_for(auth.uid(), vtype) then raise exception 'Sem permissão'; end if;
  if public.car_in_workshop(vehicle) then raise exception 'A viatura já está na oficina'; end if;

  if cur = 'workshop' or cur = 'sold' then
    -- Fica com o estado que tem: só se abre a entrada.
    if cur = 'sold' and purpose = 'sale' then
      raise exception 'Uma viatura vendida entra na oficina em garantia ou reparação externa';
    end if;
    insert into public.workshop_visits (car_id, purpose, previous_status, created_by)
    values (vehicle, purpose, cur::text, auth.uid());
  elsif cur in ('draft', 'prepared') then
    perform set_config('app.workshop_purpose', purpose, true);
    update public.cars set status = 'workshop' where id = vehicle;
    perform set_config('app.workshop_purpose', '', true);
  else
    raise exception 'Uma viatura publicada ou reservada não entra na oficina: passe-a primeiro a rascunho';
  end if;
end $$;
revoke all on function public.workshop_intake_existing(uuid, text) from public, anon;
grant execute on function public.workshop_intake_existing(uuid, text) to authenticated;

-- Garantia ou reparação externa terminada: entregue ao cliente. A viatura
-- fica no histórico da oficina (e uma vendida continua «Vendida»).
create or replace function public.workshop_deliver(vehicle uuid)
returns void language plpgsql security definer set search_path = public as $$
declare vtype text; visit record;
begin
  if not public.has_section('oficina') then raise exception 'Sem permissão'; end if;
  select vehicle_type into vtype from public.cars where id = vehicle;
  if not found then raise exception 'Viatura não encontrada'; end if;
  if not public.has_vehicle_type_for(auth.uid(), vtype) then raise exception 'Sem permissão'; end if;
  select id, purpose into visit from public.workshop_visits where car_id = vehicle and left_at is null for update;
  if not found then raise exception 'A viatura não está na oficina'; end if;
  if visit.purpose = 'sale' then
    raise exception 'Uma viatura para venda sai da oficina quando é dada como preparada';
  end if;
  update public.workshop_visits set left_at = now() where id = visit.id;
end $$;
revoke all on function public.workshop_deliver(uuid) from public, anon;
grant execute on function public.workshop_deliver(uuid) to authenticated;

-- Oficina → Preparado: só as que estão na oficina para venda.
create or replace function public.mark_vehicle_prepared(vehicle uuid) returns void
language plpgsql security definer set search_path=public as $$
declare current_status public.car_status; vtype text; p text;
begin
  if not public.has_section('oficina') then raise exception 'Sem permissão'; end if;
  select status, vehicle_type into current_status, vtype from public.cars where id = vehicle for update;
  if not found then raise exception 'Viatura não encontrada'; end if;
  if not public.has_vehicle_type_for(auth.uid(), vtype) then raise exception 'Sem permissão'; end if;
  if current_status <> 'workshop' then raise exception 'A viatura não está na oficina'; end if;
  select purpose into p from public.workshop_visits where car_id = vehicle and left_at is null;
  if not found then raise exception 'A viatura já foi entregue ao cliente'; end if;
  if p <> 'sale' then
    raise exception 'A viatura está na oficina em garantia ou reparação externa: entregue-a ao cliente';
  end if;
  update public.cars set status = 'prepared' where id = vehicle;
end $$;
revoke all on function public.mark_vehicle_prepared(uuid) from public, anon;
grant execute on function public.mark_vehicle_prepared(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Parceiros e material
-- ---------------------------------------------------------------------------
create table if not exists public.partners (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) between 1 and 120),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists partners_name_idx on public.partners(lower(trim(name)));

alter table public.partners enable row level security;
revoke all on public.partners from anon;
grant select, insert, update, delete on public.partners to authenticated;
drop policy if exists "partners: read" on public.partners;
create policy "partners: read" on public.partners for select to authenticated
using (public.has_section('oficina') or public.has_section('financeiro'));
drop policy if exists "partners: insert" on public.partners;
create policy "partners: insert" on public.partners for insert to authenticated
with check (public.has_section('oficina'));
drop policy if exists "partners: admin" on public.partners;
create policy "partners: admin" on public.partners for update to authenticated
using (public.is_admin()) with check (public.is_admin());
drop policy if exists "partners: admin delete" on public.partners;
create policy "partners: admin delete" on public.partners for delete to authenticated
using (public.is_admin());

create table if not exists public.workshop_materials (
  id              uuid primary key default gen_random_uuid(),
  -- Vazio = material da oficina (stand, limpeza, ferramentas…).
  car_id          uuid references public.cars(id) on delete cascade,
  partner_id      uuid not null references public.partners(id) on delete restrict,
  description     text not null check (length(trim(description)) between 1 and 500),
  quantity        numeric(10,2) not null default 1 check (quantity > 0),
  amount          numeric(12,2) not null check (amount > 0),
  bought_on       date not null default current_date,
  created_by      uuid default auth.uid() references public.profiles(id) on delete set null,
  created_by_name text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists workshop_materials_date_idx on public.workshop_materials(bought_on desc);
create index if not exists workshop_materials_car_idx on public.workshop_materials(car_id);
create index if not exists workshop_materials_partner_idx on public.workshop_materials(partner_id);

alter table public.workshop_materials enable row level security;
revoke all on public.workshop_materials from anon;
grant select, insert, update, delete on public.workshop_materials to authenticated;

drop policy if exists "materials: read" on public.workshop_materials;
create policy "materials: read" on public.workshop_materials for select to authenticated
using (public.has_section('oficina') and (car_id is null or public.car_type_allowed(car_id)));
drop policy if exists "materials: insert" on public.workshop_materials;
create policy "materials: insert" on public.workshop_materials for insert to authenticated
with check (public.has_section('oficina') and created_by = auth.uid()
            and (car_id is null or public.car_type_allowed(car_id)));
-- Corrigir: o próprio, ou quem está acima (a mesma regra das horas).
drop policy if exists "materials: update" on public.workshop_materials;
create policy "materials: update" on public.workshop_materials for update to authenticated
using (public.has_section('oficina') and public.can_manage_hours_of(created_by)
       and (car_id is null or public.car_type_allowed(car_id)))
with check (public.has_section('oficina') and public.can_manage_hours_of(created_by)
            and (car_id is null or public.car_type_allowed(car_id)));
drop policy if exists "materials: delete" on public.workshop_materials;
create policy "materials: delete" on public.workshop_materials for delete to authenticated
using (public.has_section('oficina') and public.can_manage_hours_of(created_by)
       and (car_id is null or public.car_type_allowed(car_id)));

create or replace function public.touch_material()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists touch_material on public.workshop_materials;
create trigger touch_material before update on public.workshop_materials
for each row execute function public.touch_material();

-- O material de uma viatura também é um custo dela (Custos e margens).
alter table public.vehicle_costs
  add column if not exists material_id uuid references public.workshop_materials(id) on delete cascade;
create unique index if not exists vehicle_costs_material_idx on public.vehicle_costs(material_id) where material_id is not null;

create or replace function public.sync_material_cost()
returns trigger language plpgsql security definer set search_path = public as $$
declare pname text; txt text;
begin
  if new.car_id is null then
    delete from public.vehicle_costs where material_id = new.id;
    return null;
  end if;
  select name into pname from public.partners where id = new.partner_id;
  txt := left(trim(new.description) || coalesce(' — ' || pname, ''), 500);
  update public.vehicle_costs
     set car_id = new.car_id, description = txt, amount = new.amount, incurred_on = new.bought_on
   where material_id = new.id;
  if not found then
    insert into public.vehicle_costs (car_id, category, description, amount, incurred_on, created_by, material_id)
    values (new.car_id, 'parts', txt, new.amount, new.bought_on, new.created_by, new.id);
  end if;
  return null;
end $$;
revoke all on function public.sync_material_cost() from public, anon, authenticated;
drop trigger if exists sync_material_cost on public.workshop_materials;
create trigger sync_material_cost after insert or update on public.workshop_materials
for each row execute function public.sync_material_cost();

-- ---------------------------------------------------------------------------
-- 3. Fotografias das viaturas na oficina
-- ---------------------------------------------------------------------------
-- Só as do estado «Na oficina»: as de uma viatura vendida em garantia
-- apareciam no site, na lista das vendidas.
create or replace function public.workshop_media_allowed(car uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.has_section('oficina')
     and exists (select 1 from public.cars c where c.id = car and c.status = 'workshop');
$$;
revoke all on function public.workshop_media_allowed(uuid) from public, anon;
grant execute on function public.workshop_media_allowed(uuid) to authenticated, service_role;

create or replace function public.workshop_media_path_allowed(object_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select case when split_part(object_name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then public.workshop_media_allowed(split_part(object_name, '/', 1)::uuid)
              else false end;
$$;
revoke all on function public.workshop_media_path_allowed(text) from public, anon;
grant execute on function public.workshop_media_path_allowed(text) to authenticated, service_role;

drop policy if exists "media: workshop write" on public.car_media;
create policy "media: workshop write" on public.car_media for all to authenticated
using (public.workshop_media_allowed(car_id)) with check (public.workshop_media_allowed(car_id));

drop policy if exists "car-media: workshop insert" on storage.objects;
create policy "car-media: workshop insert" on storage.objects for insert to authenticated
with check (bucket_id = 'car-media' and public.workshop_media_path_allowed(name));
drop policy if exists "car-media: workshop delete" on storage.objects;
create policy "car-media: workshop delete" on storage.objects for delete to authenticated
using (bucket_id = 'car-media' and public.workshop_media_path_allowed(name));

commit;
