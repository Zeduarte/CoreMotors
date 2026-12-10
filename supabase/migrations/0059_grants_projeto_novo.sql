-- 0059 · Permissões das tabelas num projeto Supabase novo
--
-- Os projetos Supabase antigos davam sozinhos SELECT/INSERT/UPDATE/DELETE em
-- todas as tabelas de `public` a anon, authenticated e service_role; as
-- migrações só tiram o que não deve ficar (REVOKE) e contam com o resto. Os
-- projetos novos já não o fazem (privilégios por defeito só "Dxtm"): as
-- tabelas criadas pelo INSTALAR ficavam sem leitura nem escrita e o backoffice
-- dava «42501: permission denied for table profiles».
--
-- 1. Repõe o que o Supabase dava (tabelas, sequências e as que vierem a ser
--    criadas). A RLS continua a decidir que linhas cada um vê.
-- 2. Volta a aplicar, pela mesma ordem, todos os REVOKE/GRANT de tabelas das
--    migrações 0001 → 0058, para ficar exatamente como num projeto antigo
--    (ex.: anon só lê algumas colunas de cars e site_settings).
--
-- Idempotente; num projeto antigo não muda nada. Aplicar no SQL Editor.

grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to anon, authenticated, service_role;
grant usage, select on all sequences in schema public to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant select, insert, update, delete on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant usage, select on sequences to anon, authenticated, service_role;

-- 2. As restrições das migrações anteriores, pela ordem em que aparecem.
revoke update on public.profiles from anon, authenticated;
grant update(full_name) on public.profiles to authenticated;
revoke insert, delete on public.profiles from anon, authenticated;
grant select,insert,update,delete on public.lead_activities,public.vehicle_financials,public.vehicle_costs,public.preparation_tasks,public.reservations,public.audit_log,public.notification_jobs,public.submission_limits to authenticated,service_role;
grant usage,select on all sequences in schema public to authenticated,service_role;
grant update(phone, birth_date, job_title) on public.profiles to authenticated;
revoke all on public.wa_messages from anon, authenticated;
revoke all on public.wa_pending_actions from anon, authenticated;
revoke all on public.olx_connection from anon, authenticated;
revoke all on public.olx_category_cache from anon, authenticated;
revoke all on public.time_entries from anon;
grant select, insert, update, delete on public.time_entries to authenticated;
revoke all on public.olx_category_details from anon, authenticated;
revoke all on public.whatsapp_connection from anon, authenticated;
revoke all on public.notification_settings from anon, authenticated;
grant select on public.notification_settings to authenticated;
grant update (whatsapp_enabled, updated_by, updated_at) on public.notification_settings to authenticated;
grant all on public.notification_settings to service_role;
revoke all on public.notification_preferences from anon, authenticated;
grant select, insert, update, delete on public.notification_preferences to authenticated;
grant all on public.notification_preferences to service_role;
revoke all on public.wa_conversation from anon, authenticated;
revoke all on sequence public.wa_conversation_id_seq from anon, authenticated;
revoke all on public.wa_media from anon, authenticated;
revoke all on sequence public.wa_media_seq_seq from anon, authenticated;
revoke all on public.stock_alert_matches from anon, authenticated;
grant select on public.stock_alert_matches to authenticated;
grant update (status, sent_at, error) on public.stock_alert_matches to authenticated;
grant all on public.stock_alert_matches to service_role;
revoke all on public.customer_settings from anon, authenticated;
grant select on public.customer_settings to authenticated;
grant update (visits_enabled, visit_schedule, customer_whatsapp, updated_at) on public.customer_settings to authenticated;
grant all on public.customer_settings to service_role;
revoke all on public.wa_contacts from anon, authenticated;
grant select on public.wa_contacts to authenticated;
revoke select on public.cars from anon;
grant select (
  id, slug, make, model, variant, year, mileage, fuel, transmission, body,
  power, displacement, color, doors, seats, price, price_on_request, status,
  featured, tagline, description, extras, location, highlights, published_at,
  sold_at, created_at, updated_at, previous_price, national, owners,
  first_owner, service_book, warranty_months, last_inspection, channels,
  registration_month, vehicle_type, point_of_sale_id, olx_attributes, badges
) on public.cars to anon;
revoke select on public.site_settings from anon;
grant select (
  id, company_name, logo_url, tagline, accent, accent_soft, updated_at,
  ga4_id, pixel_id, reservation_enabled, deposit_amount, phone, email,
  whatsapp, address_street, address_city, address_postal, address_country,
  hours, geo_lat, geo_lng, messenger
) on public.site_settings to anon;
revoke all on public.vehicle_task_totals from anon;
grant select on public.vehicle_task_totals to authenticated, service_role;
revoke all on public.olx_adverts from anon, authenticated;
revoke all on public.fb_accounts, public.fb_groups, public.fb_share_ads, public.fb_share_attempts from anon;
grant select, insert, update, delete on public.fb_accounts, public.fb_groups, public.fb_share_ads to authenticated;
revoke update, delete on public.fb_share_attempts from authenticated;
grant select, insert on public.fb_share_attempts to authenticated;
revoke all on public.user_invites from public, anon, authenticated;
revoke all on public.fb_categories, public.fb_group_joins, public.fb_schedules from anon;
grant select, insert, update, delete on public.fb_categories, public.fb_schedules to authenticated;
revoke update, delete on public.fb_group_joins from authenticated;
grant select, insert on public.fb_group_joins to authenticated;
grant select (legal_name, nif, credit_intermediary_url) on public.site_settings to anon;
