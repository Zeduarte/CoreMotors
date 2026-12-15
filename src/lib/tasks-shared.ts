/**
 * Tarefas: os tipos do quadro e as contas de datas, sem nada de servidor
 * (usados no browser e nas ações).
 */
import type { TaskListColor, TaskRepeat } from "@/lib/supabase/database.types";

export interface BoardList {
  id: string;
  name: string;
  color: TaskListColor;
  /** Vista e usada por toda a equipa. */
  shared: boolean;
  /** O utilizador é o dono (pode apagá-la e torná-la privada). */
  mine: boolean;
}

export interface BoardTask {
  id: string;
  listId: string;
  title: string;
  notes: string;
  /** AAAA-MM-DD */
  due: string | null;
  repeat: TaskRepeat | null;
  starred: boolean;
  assignee: string | null;
  car: string | null;
  position: number;
  /** Data de conclusão, ou `null` se está por fazer. */
  done: string | null;
}

export interface BoardData {
  lists: BoardList[];
  tasks: BoardTask[];
  staff: { id: string; name: string }[];
  cars: { id: string; label: string; plate: string | null }[];
  /** A migração 0064 ainda não foi aplicada. */
  missingTable: boolean;
}

export const LIST_COLORS: TaskListColor[] = ["amber", "blue", "green", "red", "violet", "gray"];

export const REPEAT_LABEL: Record<TaskRepeat, string> = {
  daily: "Diária",
  weekly: "Semanal",
  monthly: "Mensal",
  yearly: "Anual",
};

/** Hoje em Lisboa, AAAA-MM-DD. */
export function todayLisbon(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(now);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000);
}

/** A próxima data de uma tarefa que se repete (o fim do mês fica no último dia). */
export function nextDue(day: string, repeat: TaskRepeat): string {
  if (repeat === "daily") return addDays(day, 1);
  if (repeat === "weekly") return addDays(day, 7);
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const months = repeat === "monthly" ? 1 : 12;
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

/**
 * O prazo como aparece na tarefa: «Há 3 dias», «Ontem», «Hoje», «Amanhã»,
 * «Sex, 18 dez» nesta semana, «30 dez» mais longe (com o ano, se for outro).
 */
export function dueLabel(due: string, today = todayLisbon()): { text: string; overdue: boolean } {
  const diff = daysBetween(today, due);
  if (diff < 0) {
    const n = -diff;
    if (n === 1) return { text: "Ontem", overdue: true };
    if (n < 7) return { text: `Há ${n} dias`, overdue: true };
    if (n < 14) return { text: "Há 1 semana", overdue: true };
    if (n < 60) return { text: `Há ${Math.floor(n / 7)} semanas`, overdue: true };
    const months = Math.floor(n / 30);
    return { text: `Há ${months} meses`, overdue: true };
  }
  if (diff === 0) return { text: "Hoje", overdue: false };
  if (diff === 1) return { text: "Amanhã", overdue: false };
  const d = new Date(`${due}T12:00:00Z`);
  const day = d.getUTCDate();
  const month = new Intl.DateTimeFormat("pt-PT", { month: "short", timeZone: "UTC" }).format(d).replace(".", "");
  if (diff < 7) {
    const wd = new Intl.DateTimeFormat("pt-PT", { weekday: "short", timeZone: "UTC" }).format(d).replace(".", "");
    return { text: `${wd[0]!.toUpperCase()}${wd.slice(1, 3)}, ${day} ${month}`, overdue: false };
  }
  const year = due.slice(0, 4) !== today.slice(0, 4) ? ` ${due.slice(0, 4)}` : "";
  return { text: `${day} ${month}${year}`, overdue: false };
}
