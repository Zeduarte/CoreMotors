-- IUC e inspeção: as datas de cada viatura e os avisos por WhatsApp.
--
-- Cada viatura ganha a data da próxima inspeção e a data limite do IUC (ambas
-- opcionais). São da equipa: nenhuma fica visível ao público (0045: o `anon` lê
-- `cars` coluna a coluna, e estas não entram na lista).
--
-- Dois avisos novos, do separador Viaturas, DESLIGADOS por defeito (cada pessoa
-- liga-os em «O meu perfil»):
--
--   deadlines_monthly   no dia 1: IUC e inspeções do mês, e tudo o que está em atraso
--   inspection_weekly   à segunda-feira: inspeções desta semana e da próxima
--
-- Agendam-se como o das férias (0041): a manutenção corre de 15 em 15 minutos
-- e a função só age entre as 9h e as 20h de Lisboa, no dia certo; se às 9h
-- falhar, sai mais tarde nesse dia. O índice único da 0036 (aviso, registo,
-- pessoa) garante uma mensagem por pessoa e por período: o «registo» é o mês
-- ou a semana. Cada pessoa só vê os tipos de viatura a que tem acesso, por isso
-- a lista faz-se pessoa a pessoa. Sem nada a avisar, não há mensagem.
--
-- O texto vai no modelo «aviso geral», que já existe: nada a aprovar na Meta.
--
-- Pode correr-se mais do que uma vez. A 0060 é das Partilhas Fast (outra versão
-- do site) e não faz falta aqui.
begin;

alter table public.cars
  add column if not exists next_inspection date,
  add column if not exists iuc_due         date,
  -- Quando se deu o último IUC como pago.
  add column if not exists iuc_paid_on     date;

-- O mês em que a empresa paga o IUC em 2027 (Decreto-Lei 161/2026): outubro, ou
-- julho quando o total passa de 500 €. Nos outros anos a data é fixa.
alter table public.notification_settings
  add column if not exists iuc_2027_month int not null default 10;
alter table public.notification_settings drop constraint if exists notification_settings_iuc_2027_month;
alter table public.notification_settings add constraint notification_settings_iuc_2027_month
  check (iuc_2027_month in (7, 10));
grant update (iuc_2027_month) on public.notification_settings to authenticated;

-- A mesma função da 0044, com os avisos novos. O TypeScript
-- (src/lib/notification-events.ts) tem os textos; um teste compara os dois.
create or replace function public.notification_event_section(ev text)
returns text language sql immutable set search_path = public as $$
  select case ev
    -- Contactos do site, um aviso por tipo de pedido.
    when 'lead_contact'          then 'leads'
    when 'lead_test_drive'       then 'leads'
    when 'lead_offer'            then 'leads'
    when 'lead_reservation'      then 'leads'
    when 'lead_trade_in'         then 'leads'
    when 'lead_order'            then 'leads'
    when 'lead_alert'            then 'leads'
    -- Pedido de visita ao stand: a equipa confirma ou recusa pelo WhatsApp.
    when 'lead_visit'            then 'leads'
    -- Um contacto atribuído, ou fechado por um colega: só para o responsável.
    when 'lead_assigned'         then 'leads'
    when 'lead_outcome'          then 'leads'
    -- Uma reserva feita por um colega: quem vende tem de deixar de a oferecer.
    when 'vehicle_reserved'      then 'leads'
    -- E o contrário: vendida (deixar de oferecer) ou reserva terminada (voltar a).
    when 'vehicle_sold'          then 'leads'
    when 'reservation_ended'     then 'leads'
    when 'testimonial_pending'   then 'testemunhos'
    when 'vehicle_workshop'      then 'oficina'
    when 'vehicle_created'       then 'carros'
    when 'vehicle_prepared'      then 'carros'
    when 'vehicle_published'     then 'carros'
    when 'vehicle_price_changed' then 'carros'
    -- IUC e inspeções: o resumo do dia 1 e os lembretes de segunda-feira.
    when 'deadlines_monthly'     then 'carros'
    when 'inspection_weekly'     then 'carros'
    -- Férias: a área pessoal, que toda a gente tem.
    when 'leave_requested'       then 'perfil'
    when 'leave_decided'         then 'perfil'
    when 'leave_upcoming'        then 'perfil'
    -- O acesso dado pela Meta dura 60 dias; sem ele, o WhatsApp todo pára.
    when 'whatsapp_expiring'     then 'integracoes'
    else null end;
$$;

-- Desligado para quem nunca escolheu: o preço (0041) e estes dois.
create or replace function public.notification_event_default(ev text)
returns boolean language sql immutable set search_path = public as $$
  select coalesce(ev not in ('vehicle_price_changed', 'deadlines_monthly', 'inspection_weekly'), true);
$$;

-- ---------------------------------------------------------------------------
-- O agendamento
-- ---------------------------------------------------------------------------

-- As viaturas com um prazo num intervalo, dos tipos que a pessoa pode ver, por
-- data: [{make, model, variant, plate, due}]. Vendidas não contam.
create or replace function public.vehicle_deadlines(uid uuid, what text, from_day date, to_day date)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'make', c.make, 'model', c.model, 'variant', c.variant,
           'plate', c.license_plate, 'due', c.due) order by c.due, c.make, c.model, c.id), '[]'::jsonb)
    from (select id, make, model, variant, license_plate, vehicle_type, status,
                 case what when 'iuc' then iuc_due when 'inspection' then next_inspection end as due
            from public.cars) c
   where c.status <> 'sold'
     and c.due between from_day and to_day
     and public.has_vehicle_type_for(uid, c.vehicle_type);
$$;

create or replace function public.queue_whatsapp_deadlines(agora timestamptz default now())
returns int language plpgsql security definer set search_path = public as $$
declare
  hora_local timestamp := agora at time zone 'Europe/Lisbon';
  hoje date := hora_local::date;
  fim_do_mes date := (date_trunc('month', hora_local) + interval '1 month - 1 day')::date;
  r record;
  carga jsonb;
  n int := 0;
begin
  if not coalesce((select whatsapp_enabled from public.notification_settings where id = 1), false) then
    return 0;
  end if;
  if extract(hour from hora_local) < 9 or extract(hour from hora_local) >= 20 then return 0; end if;

  if extract(day from hoje) = 1 then
    for r in select profile_id from public.notification_recipients('deadlines_monthly', null, null) loop
      carga := jsonb_build_object(
        'month', hoje,
        'iuc', public.vehicle_deadlines(r.profile_id, 'iuc', hoje, fim_do_mes),
        'inspections', public.vehicle_deadlines(r.profile_id, 'inspection', hoje, fim_do_mes),
        'late_iuc', public.vehicle_deadlines(r.profile_id, 'iuc', '-infinity', hoje - 1),
        'late_inspections', public.vehicle_deadlines(r.profile_id, 'inspection', '-infinity', hoje - 1));
      if carga -> 'iuc' <> '[]' or carga -> 'inspections' <> '[]'
         or carga -> 'late_iuc' <> '[]' or carga -> 'late_inspections' <> '[]' then
        n := n + public.queue_whatsapp_notice('deadlines_monthly',
          md5('deadlines_monthly:' || hoje::text)::uuid, null, carga, null, array[r.profile_id]);
      end if;
    end loop;
  end if;

  if extract(isodow from hoje) = 1 then
    for r in select profile_id from public.notification_recipients('inspection_weekly', null, null) loop
      carga := jsonb_build_object(
        'this_week', public.vehicle_deadlines(r.profile_id, 'inspection', hoje, hoje + 6),
        'next_week', public.vehicle_deadlines(r.profile_id, 'inspection', hoje + 7, hoje + 13));
      if carga -> 'this_week' <> '[]' or carga -> 'next_week' <> '[]' then
        n := n + public.queue_whatsapp_notice('inspection_weekly',
          md5('inspection_weekly:' || hoje::text)::uuid, null, carga, null, array[r.profile_id]);
      end if;
    end loop;
  end if;
  return n;
end $$;

do $$ declare sig text; begin
  foreach sig in array array[
    'vehicle_deadlines(uuid,text,date,date)',
    'queue_whatsapp_deadlines(timestamptz)'
  ] loop
    execute 'revoke all on function public.' || sig || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || sig || ' to service_role';
  end loop;
end $$;

commit;
