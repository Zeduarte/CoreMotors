-- Ícone do separador, administradores com acessos escolhidos e as permissões
-- do valor de aquisição e das margens.
--
-- 1. `site_settings.favicon_url`: o ícone que aparece no separador do browser,
--    escolhido em Definições → Marca (cada site o seu). Vazio = o de sempre.
--
-- 2. Um administrador deixa de ter tudo: tem os separadores que o dono da
--    conta (`profiles.is_owner`) lhe der em Utilizadores. Um administrador sem
--    escolha feita (`allowed_sections` vazio, como até aqui) continua a ver
--    tudo, para ninguém ficar sem acesso ao aplicar esta migração. O dono vê
--    sempre tudo.
--
-- 3. «aquisicao» e «margem» são permissões à parte, guardadas também em
--    `allowed_sections` e desligadas por defeito para toda a gente (só o dono
--    as tem sempre). Sem «aquisicao» ninguém grava o preço de compra: a página
--    e o MCP já não o mostram, e este gatilho recusa-o na base de dados.
--
-- Pode correr-se mais do que uma vez.
begin;

alter table public.site_settings
  add column if not exists favicon_url text;
-- O site público lê-o (como o logótipo).
grant select (favicon_url) on public.site_settings to anon;

create or replace function public.has_section_for(uid uuid, section text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select case
    when is_owner then true
    when role::text = 'admin' and cardinality(allowed_sections) > 0
      then section = 'dashboard' or section = any(allowed_sections)
    when role::text = 'admin' then true
    when section = 'utilizadores' then false
    when role::text = 'mecanico' then section = 'oficina'
    when section = 'dashboard' then true
    when cardinality(allowed_sections) > 0 then section = any(allowed_sections)
    when role::text = 'chefe' then section = any(array['carros','pagina-inicial','leads','testemunhos','financeiro','partilhas'])
    when role::text = 'vendedor' then section = any(array['carros','leads','partilhas'])
    else false end from public.profiles where id = uid), false);
$$;

-- Valor de aquisição / margens: o dono sempre; os outros só se lhes foi dado.
create or replace function public.has_perk(perk text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_owner or perk = any(coalesce(allowed_sections, '{}'::text[]))
    from public.profiles where id = auth.uid()), false);
$$;
grant execute on function public.has_perk(text) to authenticated;

-- O preço de compra só muda com a permissão «aquisicao». Sem sessão (o
-- servidor com a chave de serviço, a manutenção) não há a quem perguntar.
create or replace function public.guard_purchase_price()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.has_perk('aquisicao') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.purchase_price is not null then
      raise exception 'Sem permissão para o valor de aquisição.' using errcode = '42501';
    end if;
  elsif new.purchase_price is distinct from old.purchase_price then
    raise exception 'Sem permissão para o valor de aquisição.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists vehicle_financials_purchase_guard on public.vehicle_financials;
create trigger vehicle_financials_purchase_guard
  before insert or update on public.vehicle_financials
  for each row execute function public.guard_purchase_price();

commit;
