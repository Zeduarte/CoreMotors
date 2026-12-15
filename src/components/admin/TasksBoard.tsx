"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  clearCompleted,
  completeTask,
  createTask,
  createTaskList,
  deleteTask,
  deleteTaskList,
  moveTask,
  starTask,
  updateTask,
  updateTaskList,
  type TaskResult,
} from "@/lib/actions/tasks";
import {
  LIST_COLORS,
  REPEAT_LABEL,
  addDays,
  dueLabel,
  todayLisbon,
  type BoardData,
  type BoardList,
  type BoardTask,
} from "@/lib/tasks-shared";
import type { TaskListColor, TaskRepeat } from "@/lib/supabase/database.types";
import { initials } from "./Avatar";

type View = "all" | "starred" | "mine";

const DOT: Record<TaskListColor, string> = {
  amber: "bg-amber-400",
  blue: "bg-sky-400",
  green: "bg-emerald-400",
  red: "bg-rose-400",
  violet: "bg-violet-400",
  gray: "bg-zinc-400",
};
const COLOR_NAME: Record<TaskListColor, string> = {
  amber: "Dourado",
  blue: "Azul",
  green: "Verde",
  red: "Vermelho",
  violet: "Roxo",
  gray: "Cinzento",
};
const PEOPLE = ["bg-emerald-500", "bg-pink-400", "bg-sky-500", "bg-amber-500", "bg-violet-500", "bg-teal-500"];
function personColor(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PEOPLE[h % PEOPLE.length]!;
}

const HIDDEN_KEY = "tarefas:ocultas";
const chip =
  "inline-flex items-center gap-1 rounded-md border border-white/15 px-2 py-0.5 text-[11px] leading-5 text-paper/80";

/** Corre a ação; em caso de erro avisa e devolve `null`. */
async function run<T>(p: Promise<TaskResult<T>>): Promise<T | undefined | null> {
  try {
    const res = await p;
    if (!res.ok) {
      toast.error(res.error);
      return null;
    }
    return res.data;
  } catch {
    toast.error("Sem ligação. Tente outra vez.");
    return null;
  }
}

/**
 * Quadro de tarefas à maneira do Google Tasks: barra lateral com as vistas e
 * as listas (caixa para mostrar/esconder e contador) e uma coluna por lista.
 * Melhor que o Google Tasks: responsável, viatura, cor por lista, arrastar
 * entre listas e, no telemóvel, deslizar de lista em lista.
 */
export function TasksBoard({ initial, me, carHref }: { initial: BoardData; me: string; carHref: string | null }) {
  const [lists, setLists] = useState(initial.lists);
  const [tasks, setTasks] = useState(initial.tasks);
  // Os dados novos do servidor (depois de cada ação) substituem os locais.
  useEffect(() => {
    setLists(initial.lists);
    setTasks(initial.tasks);
  }, [initial]);

  const [view, setView] = useState<View>("all");
  const [hidden, setHidden] = useState<string[]>([]);
  useEffect(() => {
    try {
      setHidden(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]"));
    } catch {}
  }, []);
  const toggleHidden = (id: string) =>
    setHidden((h) => {
      const next = h.includes(id) ? h.filter((x) => x !== id) : [...h, id];
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
      return next;
    });

  const [composeIn, setComposeIn] = useState<string | null>(null);
  const [newList, setNewList] = useState(false);
  const [listsOpen, setListsOpen] = useState(true);
  const [dragId, setDragId] = useState<string | null>(null);
  const [, start] = useTransition();
  const today = todayLisbon();

  const staff = useMemo(() => new Map(initial.staff.map((p) => [p.id, p.name])), [initial.staff]);
  const cars = useMemo(() => new Map(initial.cars.map((c) => [c.id, c])), [initial.cars]);
  const open = tasks.filter((t) => !t.done);
  const countIn = (listId: string) => open.filter((t) => t.listId === listId).length;
  const mineCount = open.filter((t) => t.assignee === me).length;
  const shown = lists.filter((l) => !hidden.includes(l.id));

  const patchTask = (id: string, p: Partial<BoardTask>) =>
    setTasks((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));

  // ---- ações -----------------------------------------------------------------
  function addTask(listId: string, input: TaskInputState) {
    const temp: BoardTask = {
      id: `tmp-${Date.now()}`,
      listId,
      ...input,
      position: Math.min(0, ...tasks.filter((t) => t.listId === listId).map((t) => t.position)) - 1,
      done: null,
    };
    setTasks((ts) => [temp, ...ts]);
    start(async () => {
      const created = await run(createTask(listId, input));
      setTasks((ts) => (created ? ts.map((t) => (t.id === temp.id ? created : t)) : ts.filter((t) => t.id !== temp.id)));
    });
  }
  function saveTask(id: string, input: TaskInputState) {
    const before = tasks.find((t) => t.id === id);
    patchTask(id, input);
    start(async () => {
      if ((await run(updateTask(id, input))) === null && before) patchTask(id, before);
    });
  }
  function toggleDone(t: BoardTask) {
    const done = t.done ? null : new Date().toISOString();
    patchTask(t.id, { done });
    start(async () => {
      const next = await run(completeTask(t.id, !!done));
      if (next === null) patchTask(t.id, { done: t.done });
      else if (next) {
        setTasks((ts) => [next, ...ts]);
        toast.success(`Próxima: ${dueLabel(next.due!, today).text}`);
      }
    });
  }
  function toggleStar(t: BoardTask) {
    patchTask(t.id, { starred: !t.starred });
    start(async () => {
      if ((await run(starTask(t.id, !t.starred))) === null) patchTask(t.id, { starred: t.starred });
    });
  }
  function removeTask(t: BoardTask) {
    setTasks((ts) => ts.filter((x) => x.id !== t.id));
    start(async () => {
      if ((await run(deleteTask(t.id))) === null) setTasks((ts) => [...ts, t]);
      else toast.success("Tarefa apagada.");
    });
  }
  /** Larga `id` antes de `beforeId` (ou no fim de `listId`). */
  function drop(id: string, listId: string, beforeId: string | null) {
    const moving = tasks.find((t) => t.id === id);
    if (!moving || id === beforeId) return;
    const col = sortOpen(tasks.filter((t) => t.listId === listId && !t.done && t.id !== id));
    const idx = beforeId ? col.findIndex((t) => t.id === beforeId) : col.length;
    const prev = col[idx - 1]?.position;
    const next = col[idx]?.position;
    const position =
      prev === undefined && next === undefined ? 0 : prev === undefined ? next! - 1 : next === undefined ? prev + 1 : (prev + next) / 2;
    patchTask(id, { listId, position });
    start(async () => {
      if ((await run(moveTask(id, listId, position))) === null) patchTask(id, { listId: moving.listId, position: moving.position });
    });
  }
  function addList(name: string) {
    start(async () => {
      const list = await run(createTaskList(name, LIST_COLORS[lists.length % LIST_COLORS.length]));
      if (list) {
        setLists((ls) => [...ls, list]);
        setNewList(false);
      }
    });
  }
  function changeList(l: BoardList, p: Partial<Pick<BoardList, "name" | "color" | "shared">>) {
    setLists((ls) => ls.map((x) => (x.id === l.id ? { ...x, ...p } : x)));
    start(async () => {
      if ((await run(updateTaskList(l.id, p))) === null) setLists((ls) => ls.map((x) => (x.id === l.id ? l : x)));
    });
  }
  function removeList(l: BoardList) {
    const n = tasks.filter((t) => t.listId === l.id).length;
    if (!confirm(`Apagar a lista «${l.name}»${n ? ` e as ${n} tarefas dela` : ""}?`)) return;
    start(async () => {
      if ((await run(deleteTaskList(l.id))) !== null) {
        setLists((ls) => ls.filter((x) => x.id !== l.id));
        setTasks((ts) => ts.filter((t) => t.listId !== l.id));
        toast.success("Lista apagada.");
      }
    });
  }
  function clearDone(l: BoardList) {
    setTasks((ts) => ts.filter((t) => !(t.listId === l.id && t.done)));
    start(async () => void (await run(clearCompleted(l.id))));
  }

  const ctx: Ctx = {
    me,
    today,
    staff: initial.staff,
    staffMap: staff,
    cars: initial.cars,
    carMap: cars,
    carHref,
    lists,
    dragId,
    setDragId,
    drop,
    toggleDone,
    toggleStar,
    saveTask,
    removeTask,
    move: (t, listId) => drop(t.id, listId, null),
  };

  // ---- vistas «Com estrela» e «Atribuídas a mim»: uma coluna só -------------
  const filtered =
    view === "starred" ? open.filter((t) => t.starred) : view === "mine" ? open.filter((t) => t.assignee === me) : [];

  return (
    <div className="flex gap-6 lg:-ml-2">
      {/* Barra lateral (computador) */}
      <aside className="hidden w-56 shrink-0 lg:block">
        <button
          type="button"
          onClick={() => {
            setView("all");
            const first = shown[0] ?? lists[0];
            if (first) {
              if (hidden.includes(first.id)) toggleHidden(first.id);
              setComposeIn(first.id);
            }
          }}
          className="mb-5 inline-flex items-center gap-2 rounded-2xl bg-white/10 px-5 py-3.5 text-sm font-semibold text-paper shadow-[0_8px_24px_-12px_rgba(0,0,0,0.9)] transition hover:bg-white/15"
        >
          <span className="text-lg leading-none">＋</span> Criar
        </button>
        <nav className="space-y-0.5 text-sm">
          <SideItem active={view === "all"} onClick={() => setView("all")} icon="◎" label="Todas as tarefas" />
          <SideItem active={view === "starred"} onClick={() => setView("starred")} icon="☆" label="Com estrela" />
          <SideItem
            active={view === "mine"}
            onClick={() => setView("mine")}
            icon="👤"
            label="Atribuídas a mim"
            count={mineCount}
          />
        </nav>
        <button
          type="button"
          onClick={() => setListsOpen((o) => !o)}
          className="mt-5 flex w-full items-center justify-between px-4 py-1 text-xs text-paper/60"
          aria-expanded={listsOpen}
        >
          Listas <span className={`transition ${listsOpen ? "" : "rotate-180"}`}>⌃</span>
        </button>
        {listsOpen && (
          <ul className="mt-1 space-y-0.5 text-sm">
            {lists.map((l) => (
              <li key={l.id}>
                <label className="flex cursor-pointer items-center gap-3 rounded-full px-4 py-1.5 hover:bg-white/5">
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={!hidden.includes(l.id)}
                    onChange={() => toggleHidden(l.id)}
                  />
                  <span
                    aria-hidden
                    className={`grid h-4 w-4 shrink-0 place-items-center rounded-[4px] border text-[10px] font-bold text-black ${
                      hidden.includes(l.id) ? "border-white/40" : `${DOT[l.color]} border-transparent`
                    }`}
                  >
                    {!hidden.includes(l.id) && "✓"}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-paper/85">{l.name}</span>
                  <span className="text-xs text-paper/45">{countIn(l.id) || ""}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 px-4">
          {newList ? (
            <InlineName placeholder="Nome da lista" onSave={addList} onCancel={() => setNewList(false)} />
          ) : (
            <button type="button" onClick={() => setNewList(true)} className="text-sm text-paper/75 hover:text-paper">
              ＋ Criar nova lista
            </button>
          )}
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        {/* Telemóvel e tablet: vistas e listas em chips */}
        <div className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1 lg:hidden">
          {(
            [
              ["all", "Todas"],
              ["starred", "★ Com estrela"],
              ["mine", `Atribuídas a mim${mineCount ? ` · ${mineCount}` : ""}`],
            ] as [View, string][]
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-xs ${
                view === v ? "border-accent bg-accent/15 text-accent" : "border-white/15 text-paper/75"
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              const name = prompt("Nome da nova lista");
              if (name?.trim()) addList(name);
            }}
            className="shrink-0 rounded-full border border-dashed border-white/20 px-3 py-1.5 text-xs text-paper/75"
          >
            ＋ Nova lista
          </button>
        </div>

        {view === "all" ? (
          <div className="-mx-4 flex snap-x snap-mandatory items-start gap-4 overflow-x-auto px-4 pb-6 md:mx-0 md:px-0">
            {shown.map((l) => (
              <ListColumn
                key={l.id}
                list={l}
                tasks={tasks.filter((t) => t.listId === l.id)}
                ctx={ctx}
                composing={composeIn === l.id}
                setComposing={(on) => setComposeIn(on ? l.id : null)}
                onAdd={(input) => addTask(l.id, input)}
                onRename={(name) => changeList(l, { name })}
                onColor={(color) => changeList(l, { color })}
                onShared={(shared) => changeList(l, { shared })}
                onClearDone={() => clearDone(l)}
                onDelete={() => removeList(l)}
              />
            ))}
            <div className="hidden w-[18rem] shrink-0 md:block">
              {newList ? (
                <div className="rounded-2xl border border-dashed border-white/15 p-4">
                  <InlineName placeholder="Nome da lista" onSave={addList} onCancel={() => setNewList(false)} />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setNewList(true)}
                  className="w-full rounded-2xl border border-dashed border-white/15 px-5 py-4 text-left text-sm text-paper/70 hover:bg-white/5"
                >
                  ＋ Criar nova lista
                </button>
              )}
            </div>
            {!shown.length && (
              <p className="text-sm text-paper/50">Todas as listas estão escondidas. Escolha-as na barra lateral.</p>
            )}
          </div>
        ) : (
          <section className="card max-w-xl p-4">
            <h2 className="mb-3 px-2 text-lg font-medium text-paper">
              {view === "starred" ? "Com estrela" : "Atribuídas a mim"}
            </h2>
            {filtered.length ? (
              <ul>
                {sortOpen(filtered).map((t) => (
                  <TaskItem key={t.id} task={t} ctx={ctx} showList />
                ))}
              </ul>
            ) : (
              <p className="px-2 py-6 text-center text-sm text-paper/50">
                {view === "starred"
                  ? "Ainda não há tarefas com estrela. Marque as mais importantes com ☆."
                  : "Não tem tarefas atribuídas."}
              </p>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

type TaskInputState = Pick<BoardTask, "title" | "notes" | "due" | "repeat" | "starred" | "assignee" | "car">;

type Ctx = {
  me: string;
  today: string;
  staff: BoardData["staff"];
  staffMap: Map<string, string>;
  cars: BoardData["cars"];
  carMap: Map<string, BoardData["cars"][number]>;
  carHref: string | null;
  lists: BoardList[];
  dragId: string | null;
  setDragId: (id: string | null) => void;
  drop: (id: string, listId: string, beforeId: string | null) => void;
  toggleDone: (t: BoardTask) => void;
  toggleStar: (t: BoardTask) => void;
  saveTask: (id: string, input: TaskInputState) => void;
  removeTask: (t: BoardTask) => void;
  move: (t: BoardTask, listId: string) => void;
};

function sortOpen(ts: BoardTask[]): BoardTask[] {
  return [...ts].sort((a, b) => a.position - b.position);
}

function SideItem({
  active,
  onClick,
  icon,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  icon: string;
  label: string;
  count?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-3 rounded-full px-4 py-2 text-left transition ${
        active ? "bg-accent/15 font-semibold text-accent" : "text-paper/85 hover:bg-white/5"
      }`}
    >
      <span aria-hidden className="w-4 text-center">
        {icon}
      </span>
      <span className="flex-1">{label}</span>
      {!!count && <span className="text-xs text-paper/45">{count}</span>}
    </button>
  );
}

function InlineName({
  placeholder,
  initial = "",
  onSave,
  onCancel,
}: {
  placeholder: string;
  initial?: string;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState(initial);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (v.trim()) onSave(v.trim());
      }}
      className="flex gap-2"
    >
      <input
        autoFocus
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        onBlur={() => (v.trim() && v.trim() !== initial ? onSave(v.trim()) : onCancel())}
        placeholder={placeholder}
        maxLength={80}
        className="w-full border-b border-accent bg-transparent py-1 text-sm text-paper outline-none placeholder:text-paper/35"
      />
    </form>
  );
}

// ---------------------------------------------------------------------------

function ListColumn({
  list,
  tasks,
  ctx,
  composing,
  setComposing,
  onAdd,
  onRename,
  onColor,
  onShared,
  onClearDone,
  onDelete,
}: {
  list: BoardList;
  tasks: BoardTask[];
  ctx: Ctx;
  composing: boolean;
  setComposing: (on: boolean) => void;
  onAdd: (input: TaskInputState) => void;
  onRename: (name: string) => void;
  onColor: (c: TaskListColor) => void;
  onShared: (shared: boolean) => void;
  onClearDone: () => void;
  onDelete: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [over, setOver] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useOutside(menuRef, () => setMenu(false), menu);
  const pending = sortOpen(tasks.filter((t) => !t.done));
  const done = tasks.filter((t) => t.done).sort((a, b) => (b.done ?? "").localeCompare(a.done ?? ""));

  return (
    <section
      aria-label={list.name}
      onDragOver={(e) => {
        if (!ctx.dragId) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (ctx.dragId) ctx.drop(ctx.dragId, list.id, null);
        ctx.setDragId(null);
      }}
      className={`card w-[85vw] max-w-[22rem] shrink-0 snap-center p-3 transition sm:w-[20rem] ${
        over ? "ring-1 ring-accent/60" : ""
      }`}
    >
      <header className="relative flex items-center gap-2.5 px-2 pb-1 pt-1.5">
        <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${DOT[list.color]}`} />
        {renaming ? (
          <InlineName
            placeholder="Nome da lista"
            initial={list.name}
            onSave={(n) => {
              onRename(n);
              setRenaming(false);
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <h2 className="min-w-0 flex-1 truncate text-lg font-medium text-paper" title={list.shared ? "Partilhada com a equipa" : "Só sua"}>
            {list.name}
          </h2>
        )}
        {!list.shared && (
          <span className="text-[10px] uppercase tracking-wide text-paper/40" title="Só o dono a vê">
            privada
          </span>
        )}
        <div ref={menuRef} className="relative">
          <button
            type="button"
            aria-label="Opções da lista"
            aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}
            className="grid h-8 w-8 place-items-center rounded-full text-paper/60 hover:bg-white/10"
          >
            ⋮
          </button>
          {menu && (
            <div className="absolute right-0 top-9 z-20 w-60 rounded-xl border border-white/10 bg-[#1c1c1e] py-2 text-sm shadow-2xl">
              <MenuButton
                onClick={() => {
                  setMenu(false);
                  setRenaming(true);
                }}
              >
                Mudar o nome
              </MenuButton>
              <div className="flex gap-2 px-4 py-2">
                {LIST_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={COLOR_NAME[c]}
                    title={COLOR_NAME[c]}
                    onClick={() => onColor(c)}
                    className={`h-5 w-5 rounded-full ${DOT[c]} ${list.color === c ? "ring-2 ring-white/80 ring-offset-2 ring-offset-[#1c1c1e]" : ""}`}
                  />
                ))}
              </div>
              {list.mine && (
                <MenuButton onClick={() => onShared(!list.shared)}>
                  {list.shared ? "Tornar privada (só eu)" : "Partilhar com a equipa"}
                </MenuButton>
              )}
              <MenuButton
                disabled={!done.length}
                onClick={() => {
                  setMenu(false);
                  onClearDone();
                }}
              >
                Apagar as concluídas
              </MenuButton>
              <hr className="my-1 border-white/10" />
              <MenuButton
                danger
                onClick={() => {
                  setMenu(false);
                  onDelete();
                }}
              >
                Apagar a lista
              </MenuButton>
            </div>
          )}
        </div>
      </header>

      {composing ? (
        <TaskEditor
          ctx={ctx}
          composer
          onSave={(input) => onAdd(input)}
          onClose={() => setComposing(false)}
        />
      ) : (
        <button
          type="button"
          onClick={() => setComposing(true)}
          className="flex w-full items-center gap-2 rounded-full px-2 py-2 text-sm font-medium text-accent hover:bg-white/5"
        >
          <span aria-hidden>✓+</span> Adicionar tarefa
        </button>
      )}

      <ul className="mt-1">
        {pending.map((t) => (
          <TaskItem key={t.id} task={t} ctx={ctx} />
        ))}
      </ul>
      {!pending.length && !composing && (
        <p className="px-2 py-4 text-center text-xs text-paper/40">Sem tarefas por fazer.</p>
      )}

      {!!done.length && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowDone((s) => !s)}
            aria-expanded={showDone}
            className="flex w-full items-center gap-1.5 rounded-full px-2 py-2 text-left text-sm text-paper/80 hover:bg-white/5"
          >
            <span className={`inline-block transition ${showDone ? "rotate-90" : ""}`}>›</span> Concluídas ({done.length})
          </button>
          {showDone && (
            <ul>
              {done.map((t) => (
                <TaskItem key={t.id} task={t} ctx={ctx} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function MenuButton({
  children,
  onClick,
  danger,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`block w-full px-4 py-2 text-left hover:bg-white/5 disabled:opacity-40 ${danger ? "text-rose-300" : "text-paper/90"}`}
    >
      {children}
    </button>
  );
}

function useOutside(ref: React.RefObject<HTMLElement | null>, cb: () => void, active = true) {
  const latest = useRef(cb);
  latest.current = cb;
  useEffect(() => {
    if (!active) return;
    const on = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) latest.current();
    };
    document.addEventListener("mousedown", on);
    document.addEventListener("touchstart", on);
    return () => {
      document.removeEventListener("mousedown", on);
      document.removeEventListener("touchstart", on);
    };
  }, [ref, active]);
}

// ---------------------------------------------------------------------------

function TaskItem({ task, ctx, showList }: { task: BoardTask; ctx: Ctx; showList?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [dropBefore, setDropBefore] = useState(false);
  const done = !!task.done;
  const due = task.due ? dueLabel(task.due, ctx.today) : null;
  const car = task.car ? ctx.carMap.get(task.car) : null;
  const person = task.assignee ? ctx.staffMap.get(task.assignee) : null;
  const list = showList ? ctx.lists.find((l) => l.id === task.listId) : null;

  if (editing && !done) {
    return (
      <li>
        <TaskEditor
          ctx={ctx}
          task={task}
          onSave={(input) => ctx.saveTask(task.id, input)}
          onClose={() => setEditing(false)}
        />
      </li>
    );
  }

  return (
    <li
      draggable={!done && !task.id.startsWith("tmp-")}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        ctx.setDragId(task.id);
      }}
      onDragEnd={() => ctx.setDragId(null)}
      onDragOver={(e) => {
        if (!ctx.dragId || done || ctx.dragId === task.id) return;
        e.preventDefault();
        e.stopPropagation();
        setDropBefore(true);
      }}
      onDragLeave={() => setDropBefore(false)}
      onDrop={(e) => {
        if (!ctx.dragId || done) return;
        e.preventDefault();
        e.stopPropagation();
        setDropBefore(false);
        ctx.drop(ctx.dragId, task.listId, task.id);
        ctx.setDragId(null);
      }}
      className={`group relative flex gap-3 rounded-xl px-2 py-2 transition hover:bg-white/[0.04] ${
        dropBefore ? "before:absolute before:inset-x-2 before:-top-px before:h-0.5 before:rounded before:bg-accent" : ""
      } ${ctx.dragId === task.id ? "opacity-40" : ""}`}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        aria-label={done ? "Marcar como por fazer" : "Marcar como concluída"}
        onClick={() => ctx.toggleDone(task)}
        className={`peer mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 text-[11px] transition ${
          done ? "border-accent bg-accent text-black" : "border-paper/60 text-transparent hover:border-accent hover:text-accent"
        }`}
      >
        ✓
      </button>
      <div
        role="button"
        tabIndex={0}
        onClick={() => !done && setEditing(true)}
        onKeyDown={(e) => e.key === "Enter" && !done && setEditing(true)}
        className="min-w-0 flex-1 cursor-pointer"
      >
        <p className={`text-[15px] leading-snug ${done ? "text-paper/45 line-through" : "text-paper"}`}>{task.title}</p>
        {task.notes && !done && <p className="mt-0.5 truncate text-xs text-paper/50">{task.notes.split("\n").join(" · ")}</p>}
        {done && task.done && (
          <p className="mt-0.5 text-xs text-paper/40">
            Concluída: {new Date(task.done).toLocaleDateString("pt-PT", { day: "numeric", month: "short" })}
          </p>
        )}
        {!done && (due || task.repeat || car || person || list) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {list && (
              <span className={chip}>
                <span className={`h-2 w-2 rounded-full ${DOT[list.color]}`} /> {list.name}
              </span>
            )}
            {due && (
              <span className={`${chip} ${due.overdue ? "!border-rose-400/60 !text-rose-300" : ""}`}>🕓 {due.text}</span>
            )}
            {task.repeat && <span className={chip}>↻ {REPEAT_LABEL[task.repeat]}</span>}
            {car &&
              (ctx.carHref ? (
                <Link
                  href={`${ctx.carHref}${car.id}`}
                  onClick={(e) => e.stopPropagation()}
                  className={`${chip} !border-sky-400/40 !text-sky-300 hover:!bg-sky-400/10`}
                >
                  🚗 {car.plate ? `${car.plate} · ` : ""}
                  {car.label}
                </Link>
              ) : (
                <span className={`${chip} !border-sky-400/40 !text-sky-300`}>🚗 {car.label}</span>
              ))}
            {person && (
              <span
                title={person}
                className={`grid h-5 w-5 place-items-center rounded-full text-[9px] font-bold text-black ${personColor(task.assignee!)}`}
              >
                {initials(person)}
              </span>
            )}
          </div>
        )}
      </div>
      {done ? (
        <button
          type="button"
          aria-label="Apagar tarefa"
          onClick={() => ctx.removeTask(task)}
          className="h-7 w-7 shrink-0 rounded-full text-paper/40 opacity-0 hover:bg-white/10 hover:text-paper group-hover:opacity-100"
        >
          🗑
        </button>
      ) : (
        <button
          type="button"
          aria-label={task.starred ? "Tirar a estrela" : "Marcar com estrela"}
          aria-pressed={task.starred}
          onClick={() => ctx.toggleStar(task)}
          className={`h-7 w-7 shrink-0 rounded-full text-base leading-none hover:bg-white/10 ${
            task.starred ? "text-amber-400" : "text-paper/40 opacity-100 md:opacity-0 md:group-hover:opacity-100"
          }`}
        >
          {task.starred ? "★" : "☆"}
        </button>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------

/**
 * Escrever uma tarefa: título, detalhes e os botões Hoje, Amanhã, data,
 * responsável e viatura. No compositor, Enter guarda e deixa escrever a
 * seguinte; a editar, guarda ao sair (como no Google Tasks).
 */
function TaskEditor({
  ctx,
  task,
  composer,
  onSave,
  onClose,
}: {
  ctx: Ctx;
  task?: BoardTask;
  composer?: boolean;
  onSave: (input: TaskInputState) => void;
  onClose: () => void;
}) {
  const blank: TaskInputState = { title: "", notes: "", due: null, repeat: null, starred: false, assignee: null, car: null };
  const [v, setV] = useState<TaskInputState>(task ? pick(task) : blank);
  const ref = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const set = (p: Partial<TaskInputState>) => setV((x) => ({ ...x, ...p }));

  function commit(close: boolean) {
    const clean = { ...v, title: v.title.trim(), notes: v.notes.trim(), repeat: v.due ? v.repeat : null };
    if (clean.title && (!task || JSON.stringify(clean) !== JSON.stringify(pick(task)))) onSave(clean);
    if (composer && !close) {
      setV(blank);
      title.current?.focus();
    } else onClose();
  }
  useOutside(ref, () => commit(true));

  const tomorrow = addDays(ctx.today, 1);
  const due = v.due ? dueLabel(v.due, ctx.today) : null;
  const pill = (on: boolean) =>
    `rounded-md border px-2.5 py-1 text-xs transition ${
      on ? "border-accent/70 bg-accent/15 text-accent" : "border-white/20 text-paper/85 hover:bg-white/5"
    }`;

  return (
    <div
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          if (composer) onClose();
          else commit(true);
        }
      }}
      className="mb-1 rounded-xl bg-white/[0.06] px-2 py-2"
    >
      <div className="flex gap-3">
        <span aria-hidden className="mt-1 h-5 w-5 shrink-0 rounded-full border-2 border-paper/40" />
        <div className="min-w-0 flex-1">
          <input
            ref={title}
            autoFocus
            value={v.title}
            onChange={(e) => set({ title: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit(false);
              }
            }}
            placeholder="Título"
            maxLength={300}
            className="w-full bg-transparent text-[15px] text-paper outline-none placeholder:text-paper/45"
          />
          <textarea
            value={v.notes}
            onChange={(e) => set({ notes: e.target.value })}
            placeholder="≡ Detalhes"
            rows={v.notes ? Math.min(6, v.notes.split("\n").length) : 1}
            maxLength={4000}
            className="mt-0.5 w-full resize-none bg-transparent text-xs text-paper/70 outline-none placeholder:text-paper/40"
          />
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <button type="button" className={pill(v.due === ctx.today)} onClick={() => set({ due: v.due === ctx.today ? null : ctx.today })}>
              Hoje
            </button>
            <button type="button" className={pill(v.due === tomorrow)} onClick={() => set({ due: v.due === tomorrow ? null : tomorrow })}>
              Amanhã
            </button>
            <label className={`${pill(!!v.due && v.due !== ctx.today && v.due !== tomorrow)} relative cursor-pointer`} title="Escolher data">
              🕓{v.due && v.due !== ctx.today && v.due !== tomorrow ? ` ${due!.text}` : ""}
              <input
                ref={dateRef}
                type="date"
                value={v.due ?? ""}
                onChange={(e) => set({ due: e.target.value || null })}
                onClick={() => dateRef.current?.showPicker?.()}
                className="absolute inset-0 cursor-pointer opacity-0"
                aria-label="Data"
              />
            </label>
            {v.due && (
              <ChipSelect
                label="Repetir"
                icon="↻"
                value={v.repeat ?? ""}
                onChange={(x) => set({ repeat: (x || null) as TaskRepeat | null })}
                options={[["", "Não repete"], ...Object.entries(REPEAT_LABEL)]}
                active={!!v.repeat}
                pill={pill}
              />
            )}
            <ChipSelect
              label="Responsável"
              icon="👤"
              value={v.assignee ?? ""}
              onChange={(x) => set({ assignee: x || null })}
              options={[["", "Ninguém"], ...ctx.staff.map((p) => [p.id, p.id === ctx.me ? `${p.name} (eu)` : p.name] as [string, string])]}
              active={!!v.assignee}
              pill={pill}
              shown={v.assignee ? initials(ctx.staffMap.get(v.assignee) ?? "?") : ""}
            />
            <ChipSelect
              label="Viatura"
              icon="🚗"
              value={v.car ?? ""}
              onChange={(x) => set({ car: x || null })}
              options={[
                ["", "Sem viatura"],
                ...ctx.cars.map((c) => [c.id, `${c.label}${c.plate ? ` · ${c.plate}` : ""}`] as [string, string]),
              ]}
              active={!!v.car}
              pill={pill}
              shown={v.car ? (ctx.carMap.get(v.car)?.plate ?? ctx.carMap.get(v.car)?.label ?? "") : ""}
            />
          </div>
          {task && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <select
                aria-label="Mudar de lista"
                value={task.listId}
                onChange={(e) => {
                  commit(true);
                  ctx.move(task, e.target.value);
                }}
                className="rounded-md border border-white/15 bg-transparent px-2 py-1 text-paper/80"
              >
                {ctx.lists.map((l) => (
                  <option key={l.id} value={l.id} className="bg-[#1c1c1e]">
                    {l.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  ctx.removeTask(task);
                }}
                className="rounded-md px-2 py-1 text-rose-300 hover:bg-rose-400/10"
              >
                Apagar
              </button>
            </div>
          )}
          <div className="mt-2 flex justify-end gap-2 text-xs md:hidden">
            <button type="button" onClick={onClose} className="px-2 py-1 text-paper/60">
              Cancelar
            </button>
            <button type="button" onClick={() => commit(true)} className="rounded-md bg-accent px-3 py-1 font-semibold text-black">
              Guardar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function pick(t: BoardTask): TaskInputState {
  return { title: t.title, notes: t.notes, due: t.due, repeat: t.repeat, starred: t.starred, assignee: t.assignee, car: t.car };
}

function ChipSelect({
  label,
  icon,
  value,
  onChange,
  options,
  active,
  pill,
  shown,
}: {
  label: string;
  icon: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
  active: boolean;
  pill: (on: boolean) => string;
  shown?: string;
}) {
  const current = options.find(([k]) => k === value)?.[1];
  return (
    <label className={`${pill(active)} relative cursor-pointer`} title={active ? `${label}: ${current}` : label}>
      {icon}
      {active && ` ${shown ?? current}`}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        {options.map(([k, l]) => (
          <option key={k} value={k} className="bg-[#1c1c1e] text-white">
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}
