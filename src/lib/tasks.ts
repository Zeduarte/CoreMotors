import "server-only";
import { createClient } from "@/lib/supabase/server";
import { allRows } from "@/lib/pagination";
import type { TaskListColor, TaskRepeat } from "@/lib/supabase/database.types";
import type { BoardData, BoardList, BoardTask } from "@/lib/tasks-shared";

/** As conclusões mais antigas do que isto não vêm para o quadro. */
const DONE_DAYS = 120;

/**
 * Tudo o que o quadro de Tarefas precisa: as listas que o utilizador vê, as
 * tarefas delas (e as que lhe estão atribuídas noutras), a equipa e as
 * viaturas que se podem ligar a uma tarefa.
 *
 * Quem ainda não tem nenhuma lista sua fica logo com «As minhas tarefas»
 * (privada), como no Google Tasks.
 */
export async function getTaskBoard(userId: string): Promise<BoardData> {
  const db = await createClient();
  const lists = await db
    .from("task_lists")
    .select("id, name, color, position, shared, owner_id")
    .order("position")
    .order("created_at");
  if (lists.error) {
    return { lists: [], tasks: [], staff: [], cars: [], missingTable: true };
  }
  let rows = lists.data ?? [];
  if (!rows.some((l) => l.owner_id === userId)) {
    const first = rows.length ? Math.min(...rows.map((l) => l.position)) - 1 : 0;
    const { data } = await db
      .from("task_lists")
      .insert({ name: "As minhas tarefas", color: "amber", shared: false, owner_id: userId, position: first })
      .select("id, name, color, position, shared, owner_id")
      .single();
    if (data) rows = [data, ...rows];
  }

  const since = new Date(Date.now() - DONE_DAYS * 86400000).toISOString();
  const [tasks, staff] = await Promise.all([
    allRows((a, b) =>
      db
        .from("tasks")
        .select("id, list_id, title, notes, due_on, repeat, starred, assignee_id, car_id, position, completed_at")
        .or(`completed_at.is.null,completed_at.gte.${since}`)
        .order("position")
        .order("created_at")
        .range(a, b),
    ).catch(() => []),
    db.rpc("staff_directory"),
  ]);

  // As viaturas: as que se podem escolher e as que já estão nas tarefas.
  const carIds = [...new Set(tasks.map((t) => t.car_id).filter((x): x is string => !!x))];
  const carRows = await allRows((a, b) =>
    db
      .from("cars")
      .select("id, make, model, license_plate, status")
      .in("status", ["workshop", "draft", "prepared", "published", "reserved"])
      .order("updated_at", { ascending: false })
      .order("id")
      .range(a, b),
  ).catch(() => []);
  const known = new Set(carRows.map((c) => c.id));
  const missing = carIds.filter((id) => !known.has(id));
  const extra = missing.length
    ? ((await db.from("cars").select("id, make, model, license_plate, status").in("id", missing)).data ?? [])
    : [];
  const label = (c: { make: string; model: string; license_plate: string | null }) =>
    [c.make, c.model !== "—" ? c.model : ""].filter(Boolean).join(" ");

  const boardLists: BoardList[] = rows.map((l) => ({
    id: l.id,
    name: l.name,
    color: l.color as TaskListColor,
    shared: l.shared,
    mine: l.owner_id === userId,
  }));
  const boardTasks: BoardTask[] = tasks.map((t) => ({
    id: t.id,
    listId: t.list_id,
    title: t.title,
    notes: t.notes ?? "",
    due: t.due_on,
    repeat: (t.repeat as TaskRepeat | null) ?? null,
    starred: t.starred,
    assignee: t.assignee_id,
    car: t.car_id,
    position: t.position,
    done: t.completed_at,
  }));

  return {
    lists: boardLists,
    tasks: boardTasks,
    staff: ((staff.data ?? []) as { id: string; full_name: string }[])
      .map((p) => ({ id: p.id, name: p.full_name || "—" }))
      .sort((a, b) => a.name.localeCompare(b.name, "pt")),
    cars: [...carRows, ...extra].map((c) => ({ id: c.id, label: label(c), plate: c.license_plate })),
    missingTable: false,
  };
}
