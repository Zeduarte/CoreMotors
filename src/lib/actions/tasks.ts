"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentProfile } from "@/lib/admin-queries";
import { LIST_COLORS, nextDue, type BoardList, type BoardTask } from "@/lib/tasks-shared";
import type { TaskListColor, TaskRepeat } from "@/lib/supabase/database.types";

/**
 * Tarefas (/admin/tarefas). Toda a gente do backoffice as tem; quem vê o quê
 * fica com a base de dados (RLS da 0064): as listas partilhadas são da
 * equipa, as privadas só do dono, e o responsável vê sempre as suas.
 */

export type TaskResult<T = undefined> = { ok: true; data?: T } | { ok: false; error: string };

const MISSING = "Falta aplicar a migração 0064_tarefas.sql no Supabase.";
const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida");
const repeat = z.enum(["daily", "weekly", "monthly", "yearly"]);

function fail(error: { message: string } | null, fallback: string): { ok: false; error: string } {
  if (error) console.error("tarefas:", error.message);
  return {
    ok: false,
    error: error && /task_lists|tasks|does not exist|schema cache/i.test(error.message) ? MISSING : fallback,
  };
}

async function session() {
  const me = await getCurrentProfile();
  if (!me) throw new Error("Sessão terminada.");
  return { me, db: await createClient() };
}

const done = () => revalidatePath("/admin/tarefas");

// ---------------------------------------------------------------------------
// Listas
// ---------------------------------------------------------------------------

const listName = z.string().trim().min(1, "Dê um nome à lista").max(80, "Nome demasiado longo");

export async function createTaskList(name: string, color?: TaskListColor): Promise<TaskResult<BoardList>> {
  const parsed = listName.safeParse(name);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]!.message };
  const { me, db } = await session();
  const { data: last } = await db.from("task_lists").select("position").order("position", { ascending: false }).limit(1);
  const { data, error } = await db
    .from("task_lists")
    .insert({
      name: parsed.data,
      color: color && LIST_COLORS.includes(color) ? color : "blue",
      shared: true,
      owner_id: me.id,
      position: (last?.[0]?.position ?? 0) + 1,
    })
    .select("id, name, color, shared")
    .single();
  if (error || !data) return fail(error, "Não foi possível criar a lista.");
  done();
  return { ok: true, data: { ...data, color: data.color as TaskListColor, mine: true } };
}

const listPatch = z.object({
  name: listName.optional(),
  color: z.enum(LIST_COLORS as [TaskListColor, ...TaskListColor[]]).optional(),
  shared: z.boolean().optional(),
});

export async function updateTaskList(id: string, patch: z.input<typeof listPatch>): Promise<TaskResult> {
  const parsed = listPatch.safeParse(patch);
  if (!uuid.safeParse(id).success || !parsed.success) {
    return { ok: false, error: parsed.success ? "Lista inválida." : parsed.error.issues[0]!.message };
  }
  const { db } = await session();
  const { data, error } = await db.from("task_lists").update(parsed.data).eq("id", id).select("id");
  if (error && /Só o dono/.test(error.message)) return { ok: false, error: "Só o dono da lista a pode tornar privada." };
  if (error || !data?.length) return fail(error, "Não foi possível alterar a lista.");
  done();
  return { ok: true };
}

export async function deleteTaskList(id: string): Promise<TaskResult> {
  if (!uuid.safeParse(id).success) return { ok: false, error: "Lista inválida." };
  const { db } = await session();
  const { data, error } = await db.from("task_lists").delete().eq("id", id).select("id");
  if (error || !data?.length) return fail(error, "Só o dono da lista (ou um administrador) a pode apagar.");
  done();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Tarefas
// ---------------------------------------------------------------------------

const taskFields = z.object({
  title: z.string().trim().min(1, "Escreva o título").max(300, "Título demasiado longo"),
  notes: z.string().max(4000, "Detalhes demasiado longos").transform((s) => s.trim() || null),
  due_on: day.nullable(),
  repeat: repeat.nullable(),
  starred: z.boolean(),
  assignee_id: uuid.nullable(),
  car_id: uuid.nullable(),
});

type TaskInput = {
  title: string;
  notes?: string;
  due?: string | null;
  repeat?: TaskRepeat | null;
  starred?: boolean;
  assignee?: string | null;
  car?: string | null;
};

function toRow(t: TaskInput) {
  return {
    title: t.title,
    notes: t.notes ?? "",
    due_on: t.due ?? null,
    repeat: t.due ? (t.repeat ?? null) : null,
    starred: t.starred ?? false,
    assignee_id: t.assignee ?? null,
    car_id: t.car ?? null,
  };
}

const COLS = "id, list_id, title, notes, due_on, repeat, starred, assignee_id, car_id, position, completed_at";

type Row = {
  id: string;
  list_id: string;
  title: string;
  notes: string | null;
  due_on: string | null;
  repeat: string | null;
  starred: boolean;
  assignee_id: string | null;
  car_id: string | null;
  position: number;
  completed_at: string | null;
};

function toBoard(r: Row): BoardTask {
  return {
    id: r.id,
    listId: r.list_id,
    title: r.title,
    notes: r.notes ?? "",
    due: r.due_on,
    repeat: r.repeat as TaskRepeat | null,
    starred: r.starred,
    assignee: r.assignee_id,
    car: r.car_id,
    position: r.position,
    done: r.completed_at,
  };
}

/** Nova tarefa no topo da lista (como no Google Tasks). */
export async function createTask(listId: string, input: TaskInput): Promise<TaskResult<BoardTask>> {
  const parsed = taskFields.safeParse(toRow(input));
  if (!uuid.safeParse(listId).success) return { ok: false, error: "Lista inválida." };
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]!.message };
  const { me, db } = await session();
  const { data: first } = await db
    .from("tasks")
    .select("position")
    .eq("list_id", listId)
    .is("completed_at", null)
    .order("position")
    .limit(1);
  const { data, error } = await db
    .from("tasks")
    .insert({ ...parsed.data, list_id: listId, position: (first?.[0]?.position ?? 1) - 1, created_by: me.id })
    .select(COLS)
    .single();
  if (error || !data) return fail(error, "Não foi possível criar a tarefa.");
  done();
  return { ok: true, data: toBoard(data) };
}

export async function updateTask(id: string, input: TaskInput): Promise<TaskResult> {
  const parsed = taskFields.safeParse(toRow(input));
  if (!uuid.safeParse(id).success) return { ok: false, error: "Tarefa inválida." };
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]!.message };
  const { db } = await session();
  const { data, error } = await db.from("tasks").update(parsed.data).eq("id", id).select("id");
  if (error || !data?.length) return fail(error, "Não foi possível guardar a tarefa.");
  done();
  return { ok: true };
}

export async function starTask(id: string, starred: boolean): Promise<TaskResult> {
  if (!uuid.safeParse(id).success) return { ok: false, error: "Tarefa inválida." };
  const { db } = await session();
  const { data, error } = await db.from("tasks").update({ starred: !!starred }).eq("id", id).select("id");
  if (error || !data?.length) return fail(error, "Não foi possível marcar a tarefa.");
  done();
  return { ok: true };
}

/**
 * Marca como feita (ou volta a abrir). Uma tarefa que se repete, ao ficar
 * feita, cria logo a seguinte com o próximo prazo.
 */
export async function completeTask(id: string, completed: boolean): Promise<TaskResult<BoardTask | null>> {
  if (!uuid.safeParse(id).success) return { ok: false, error: "Tarefa inválida." };
  const { me, db } = await session();
  const { data, error } = await db
    .from("tasks")
    .update({ completed_at: completed ? new Date().toISOString() : null })
    .eq("id", id)
    .select(COLS)
    .single();
  if (error || !data) return fail(error, "Não foi possível atualizar a tarefa.");
  let next: BoardTask | null = null;
  if (completed && data.repeat && data.due_on) {
    const { data: copy } = await db
      .from("tasks")
      .insert({
        list_id: data.list_id,
        title: data.title,
        notes: data.notes,
        due_on: nextDue(data.due_on, data.repeat as TaskRepeat),
        repeat: data.repeat as TaskRepeat,
        starred: data.starred,
        assignee_id: data.assignee_id,
        car_id: data.car_id,
        position: data.position,
        created_by: me.id,
      })
      .select(COLS)
      .single();
    if (copy) next = toBoard(copy);
  }
  done();
  return { ok: true, data: next };
}

/** Muda a ordem ou passa a tarefa para outra lista. */
export async function moveTask(id: string, listId: string, position: number): Promise<TaskResult> {
  if (!uuid.safeParse(id).success || !uuid.safeParse(listId).success || !Number.isFinite(position)) {
    return { ok: false, error: "Movimento inválido." };
  }
  const { db } = await session();
  const { data, error } = await db.from("tasks").update({ list_id: listId, position }).eq("id", id).select("id");
  if (error || !data?.length) return fail(error, "Não foi possível mover a tarefa.");
  done();
  return { ok: true };
}

export async function deleteTask(id: string): Promise<TaskResult> {
  if (!uuid.safeParse(id).success) return { ok: false, error: "Tarefa inválida." };
  const { db } = await session();
  const { data, error } = await db.from("tasks").delete().eq("id", id).select("id");
  if (error || !data?.length) return fail(error, "Não foi possível apagar a tarefa.");
  done();
  return { ok: true };
}

/** Apaga as concluídas de uma lista. */
export async function clearCompleted(listId: string): Promise<TaskResult> {
  if (!uuid.safeParse(listId).success) return { ok: false, error: "Lista inválida." };
  const { db } = await session();
  const { error } = await db.from("tasks").delete().eq("list_id", listId).not("completed_at", "is", null);
  if (error) return fail(error, "Não foi possível apagar as concluídas.");
  done();
  return { ok: true };
}
