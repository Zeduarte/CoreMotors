-- Que migrações já estão aplicadas nesta base de dados? (0001 → 0065)
--
-- Cole isto no Supabase → SQL Editor e carregue em Run. Cada linha diz se a
-- migração está aplicada, pela presença de algo que só ela cria; a última
-- linha é o resumo. Aplique as que disserem «FALTA», uma de cada vez e por
-- ordem de número (supabase/migrations/<número>_*.sql).
--
-- Só lê o catálogo: não altera nada e pode correr-se as vezes que quiser.
-- Ao acrescentar uma migração nova, acrescente aqui a linha dela
-- (tests/database.test.mjs falha se faltar alguma).

with m(migracao, aplicada) as (values
  ('0001_init',
    to_regclass('public.cars') is not null and to_regclass('public.leads') is not null),
  ('0002_site_content',
    to_regclass('public.site_content') is not null),
  ('0003_roles_branding',
    to_regclass('public.site_settings') is not null),
  ('0004_leads_crm',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'leads' and column_name = 'car_details')),
  ('0005_trust',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'cars' and column_name = 'warranty_months')),
  ('0006_growth',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'site_settings' and column_name = 'reservation_enabled')),
  ('0007_company',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'site_settings' and column_name = 'phone')),
  ('0008_public_submissions',
    exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
            where t.typname = 'lead_kind' and e.enumlabel = 'offer')),
  ('0009_roles_permissions',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'profiles' and column_name = 'allowed_sections')),
  ('0010_messenger',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'site_settings' and column_name = 'messenger')),
  ('0011_lead_alert',
    exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
            where t.typname = 'lead_kind' and e.enumlabel = 'alert')),
  ('0012_mechanic',
    to_regclass('public.vehicle_tasks') is not null),
  ('0013_operations',
    to_regclass('public.reservations') is not null and to_regclass('public.audit_log') is not null),
  ('0014_channel_listings',
    to_regclass('public.channel_listings') is not null),
  ('0015_fix_work_hours',
    exists (select 1 from pg_proc where proname = 'calculate_work_hours'
            and prosrc like '%start_time is null%')),
  ('0016_workshop_rate',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'site_settings' and column_name = 'workshop_hourly_rate')),
  ('0017_workshop_costs_and_rate',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'vehicle_financials' and column_name = 'hourly_rate_override')),
  ('0018_showroom',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'cars' and column_name = 'registration_month')),
  ('0019_vehicle_worlds',
    exists (select 1 from pg_proc where proname = 'create_workshop_intake_for_type')),
  ('0020_profile_vehicle_types',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'profiles' and column_name = 'allowed_vehicle_types')),
  ('0021_profile_and_leave',
    to_regclass('public.leave_balances') is not null),
  ('0022_leave_hierarchy',
    exists (select 1 from pg_proc where proname = 'can_decide_leave_for')),
  ('0023_profile_write_grants',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'profiles' and column_name = 'job_title')
    and has_column_privilege('authenticated', 'public.profiles', 'job_title', 'UPDATE')),
  ('0024_whatsapp_orders',
    to_regclass('public.wa_messages') is not null),
  ('0025_olx',
    to_regclass('public.olx_connection') is not null),
  ('0026_profile_owner',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'profiles' and column_name = 'is_owner')),
  ('0027_workshop_statuses',
    exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
            where t.typname = 'car_status' and e.enumlabel = 'workshop')),
  ('0028_workshop_flow',
    exists (select 1 from pg_proc where proname = 'mark_vehicle_prepared')),
  ('0029_time_entries',
    to_regclass('public.time_entries') is not null),
  ('0030_olx_stats',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'channel_listings' and column_name = 'views')),
  ('0031_olx_category_per_car',
    to_regclass('public.olx_category_details') is not null),
  ('0032_olx_fields',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'cars' and column_name = 'olx_attributes')),
  ('0033_body_types',
    exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
            where t.typname = 'body_type' and e.enumlabel = 'Moto 4')),
  ('0034_vehicle_badges',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'cars' and column_name = 'badges')),
  ('0035_whatsapp_connection',
    to_regclass('public.whatsapp_connection') is not null),
  ('0036_whatsapp_notifications',
    to_regclass('public.notification_preferences') is not null),
  ('0037_wa_conversation',
    to_regclass('public.wa_conversation') is not null),
  ('0038_wa_more_actions',
    exists (select 1 from pg_proc where proname = 'wa_update_car')),
  ('0039_wa_media',
    to_regclass('public.wa_media') is not null),
  ('0040_wa_site_settings',
    exists (select 1 from pg_proc where proname = 'wa_update_site_settings')),
  ('0041_more_notifications',
    exists (select 1 from pg_proc where proname = 'queue_whatsapp_leave_upcoming')),
  ('0042_alerts_visits',
    to_regclass('public.customer_settings') is not null
    and to_regclass('public.stock_alert_matches') is not null),
  ('0043_wa_contacts',
    to_regclass('public.wa_contacts') is not null),
  ('0044_visit_confirm',
    exists (select 1 from pg_proc where proname = 'wa_set_visit')),
  ('0045_public_privacy',
    exists (select 1 from pg_policies
            where schemaname = 'storage' and tablename = 'objects' and policyname = 'car-media: staff read')),
  -- Um `grant select on public.cars to anon` posterior (para repor um site
  -- antigo que pede `select *`) desfaz a privacidade sem tirar a política:
  -- volta a correr a 0045 depois do deploy.
  ('0045_public_privacy (matrícula e custos privados)',
    not has_table_privilege('anon', 'public.cars', 'SELECT')
    and not has_table_privilege('anon', 'public.site_settings', 'SELECT')),
  ('0046_backoffice_rules',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'vehicle_tasks' and column_name = 'created_by_name')),
  ('0047_backoffice_sales_visits',
    exists (select 1 from pg_proc where proname = 'car_has_sales_history')),
  ('0048_security_hardening',
    exists (select 1 from pg_policies
            where schemaname = 'public' and tablename = 'wa_contacts' and policyname = 'wa_contacts: staff read'
              and qual like '%integracoes%')),
  -- A 0048 não cria o índice se houver telefones repetidos nos perfis (só
  -- deixa um aviso): corrigir esses perfis e voltar a correr a 0048.
  ('0048_security_hardening (telefone único)',
    to_regclass('public.profiles_phone_unique') is not null),
  ('0049_site_settings_admin',
    exists (select 1 from pg_policies
            where schemaname = 'public' and tablename = 'site_content' and policyname = 'content: admin-only keys update')),
  ('0050_vehicle_type_rls',
    exists (select 1 from pg_policies
            where schemaname = 'public' and tablename = 'audit_log' and policyname = 'audit: vehicle type')
    and exists (select 1 from pg_policies
            where schemaname = 'storage' and tablename = 'objects' and policyname = 'car-media: vehicle type read')
    and pg_get_functiondef('public.validate_showroom_location()'::regprocedure) like '%coalesce(new, old)%'
    and pg_get_functiondef('public.close_vehicle_sale(uuid,numeric,date)'::regprocedure) like '%has_vehicle_type_for%'),
  ('0051_olx_adverts',
    to_regclass('public.olx_adverts') is not null),
  ('0052_facebook_shares',
    to_regclass('public.fb_share_attempts') is not null
    and pg_get_functiondef('public.has_section_for(uuid,text)'::regprocedure) like '%partilhas%'),
  ('0053_usernames_invites',
    to_regclass('public.user_invites') is not null
    and to_regclass('public.profiles_username_unique') is not null
    and to_regprocedure('public.login_email(text)') is not null
    and to_regprocedure('public.claim_user_invite(text)') is not null
    and pg_get_functiondef('public.has_section_for(uuid,text)'::regprocedure) like '%''utilizadores'' then false%'),
  ('0054_mark_vehicle_sold',
    to_regprocedure('public.mark_vehicle_sold(uuid,numeric,date)') is not null),
  ('0055_site_theme_owner',
    exists (select 1 from pg_policies
            where schemaname = 'public' and tablename = 'site_content' and policyname = 'content: owner-only keys update')),
  ('0056_facebook_discovery',
    to_regclass('public.fb_categories') is not null
    and to_regclass('public.fb_group_joins') is not null
    and to_regclass('public.fb_schedules') is not null),
  ('0057_projeto_proprio',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'site_settings' and column_name = 'legal_name')
    and to_regprocedure('public.setup_owner(text,text)') is not null),
  ('0058_fb_post_url',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'fb_share_attempts' and column_name = 'post_url')),
  -- Num projeto Supabase novo as tabelas nascem sem SELECT para ninguém
  -- (42501: permission denied for table profiles).
  ('0059_grants_projeto_novo',
    has_table_privilege('authenticated', 'public.leads', 'SELECT')
    and has_table_privilege('service_role', 'public.cars', 'SELECT')
    and has_column_privilege('authenticated', 'public.cars', 'price', 'SELECT')),
  ('0060_partilhas_fast',
    to_regclass('public.fb_fast_accounts') is not null
    and to_regclass('public.fb_fast_runs') is not null
    and to_regprocedure('public.fb_fast_claim(uuid,text,jsonb)') is not null),
  ('0061_iuc_inspecao',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'cars' and column_name = 'iuc_due')
    and to_regprocedure('public.queue_whatsapp_deadlines(timestamptz)') is not null),
  ('0062_favicon_permissoes',
    exists (select 1 from information_schema.columns
            where table_schema = 'public' and table_name = 'site_settings' and column_name = 'favicon_url')
    and to_regprocedure('public.has_perk(text)') is not null),
  ('0063_oficina_material',
    to_regclass('public.workshop_visits') is not null
    and to_regclass('public.workshop_materials') is not null
    and to_regprocedure('public.workshop_deliver(uuid)') is not null),
  ('0064_tarefas',
    to_regclass('public.task_lists') is not null
    and to_regclass('public.tasks') is not null
    and to_regprocedure('public.task_list_visible(uuid)') is not null),
  ('0065_partilhar_remotamente',
    to_regclass('public.fb_fast_devices') is not null
    and to_regclass('public.fb_fast_remote') is not null
    and to_regprocedure('public.fb_fast_remote_ping(uuid)') is not null)
)
select migracao, estado from (
  select migracao, case when aplicada then 'aplicada' else 'FALTA' end as estado
  from m
  union all
  select 'RESUMO',
    case when bool_and(aplicada) then 'tudo aplicado'
         else count(*) filter (where not aplicada) || ' em falta (de ' || count(*) || ')' end
  from m
) as r
order by migracao = 'RESUMO', migracao;
