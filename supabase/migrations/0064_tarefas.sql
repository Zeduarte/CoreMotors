-- Tarefas (à maneira do Google Tasks), em /admin/tarefas.
--
-- 1. `task_lists`: as listas, com nome, cor, ordem e dono. Uma lista partilhada
--    (`shared`) é vista e usada por toda a equipa; uma não partilhada, só pelo
--    dono.
-- 2. `tasks`: as tarefas de cada lista: título, detalhes, prazo, repetição,
--    estrela, responsável, viatura (opcional), ordem e data de conclusão.
--    Quem é responsável por uma tarefa vê-a, mesmo numa lista que não é sua.
--
-- Pode correr-se mais do que uma vez.
begin;

create table if not exists public.task_lists (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) between 1 and 80),
  color      text not null default 'amber' check (color in ('amber', 'blue', 'green', 'red', 'violet', 'gray')),
  position   double precision not null default 0,
  shared     boolean not null default true,
  owner_id   uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists task_lists_position_idx on public.task_lists(position);

create table if not exists public.tasks (
  id           uuid primary key default gen_random_uuid(),
  list_id      uuid not null references public.task_lists(id) on delete cascade,
  title        text not null check (length(trim(title)) between 1 and 300),
  notes        text check (notes is null or length(notes) <= 4000),
  due_on       date,
  repeat       text check (repeat in ('daily', 'weekly', 'monthly', 'yearly')),
  starred      boolean not null default false,
  assignee_id  uuid references public.profiles(id) on delete set null,
  car_id       uuid references public.cars(id) on delete set null,
  position     double precision not null default 0,
  completed_at timestamptz,
  created_by   uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists tasks_list_idx on public.tasks(list_id, completed_at, position);
create index if not exists tasks_assignee_idx on public.tasks(assignee_id) where completed_at is null;

-- A lista é visível para quem está a pedir?
create or replace function public.task_list_visible(list uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_staff() and exists (
    select 1 from public.task_lists l where l.id = list and (l.shared or l.owner_id = auth.uid())
  );
$$;
revoke all on function public.task_list_visible(uuid) from public, anon;
grant execute on function public.task_list_visible(uuid) to authenticated, service_role;

alter table public.task_lists enable row level security;
revoke all on public.task_lists from anon;
grant select, insert, update, delete on public.task_lists to authenticated;

drop policy if exists "task_lists: read" on public.task_lists;
create policy "task_lists: read" on public.task_lists for select to authenticated
using (public.is_staff() and (shared or owner_id = auth.uid()
       or exists (select 1 from public.tasks t where t.list_id = task_lists.id and t.assignee_id = auth.uid())));
drop policy if exists "task_lists: insert" on public.task_lists;
create policy "task_lists: insert" on public.task_lists for insert to authenticated
with check (public.is_staff() and owner_id = auth.uid());
-- Mudar o nome, a cor ou a ordem: quem a vê (se é partilhada) ou o dono.
-- Tornar privada ou passar a outro dono: só o dono ou um administrador
-- (gatilho abaixo).
drop policy if exists "task_lists: update" on public.task_lists;
create policy "task_lists: update" on public.task_lists for update to authenticated
using (public.is_staff() and (shared or owner_id = auth.uid()))
with check (public.is_staff() and (shared or owner_id = auth.uid()));

create or replace function public.guard_task_list()
returns trigger language plpgsql set search_path = public as $$
begin
  if (new.owner_id is distinct from old.owner_id or new.shared is distinct from old.shared)
     and auth.uid() is not null and old.owner_id <> auth.uid() and not public.is_admin() then
    raise exception 'Só o dono da lista a pode tornar privada ou passar a outra pessoa';
  end if;
  return new;
end $$;
drop trigger if exists guard_task_list on public.task_lists;
create trigger guard_task_list before update on public.task_lists
for each row execute function public.guard_task_list();
drop policy if exists "task_lists: delete" on public.task_lists;
create policy "task_lists: delete" on public.task_lists for delete to authenticated
using (public.is_staff() and (owner_id = auth.uid() or public.is_admin()));

alter table public.tasks enable row level security;
revoke all on public.tasks from anon;
grant select, insert, update, delete on public.tasks to authenticated;

drop policy if exists "tasks: read" on public.tasks;
create policy "tasks: read" on public.tasks for select to authenticated
using (public.task_list_visible(list_id) or (public.is_staff() and assignee_id = auth.uid()));
drop policy if exists "tasks: insert" on public.tasks;
create policy "tasks: insert" on public.tasks for insert to authenticated
with check (public.task_list_visible(list_id));
drop policy if exists "tasks: update" on public.tasks;
create policy "tasks: update" on public.tasks for update to authenticated
using (public.task_list_visible(list_id) or (public.is_staff() and assignee_id = auth.uid()))
with check (public.task_list_visible(list_id) or (public.is_staff() and assignee_id = auth.uid()));
drop policy if exists "tasks: delete" on public.tasks;
create policy "tasks: delete" on public.tasks for delete to authenticated
using (public.task_list_visible(list_id));

create or replace function public.touch_task()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists touch_task on public.tasks;
create trigger touch_task before update on public.tasks
for each row execute function public.touch_task();

commit;
