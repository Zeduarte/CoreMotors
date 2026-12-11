/**
 * Prazos da inspeção e do IUC de cada viatura. Funções puras: a ficha usa-as
 * para preencher e o servidor para passar o IUC ao ano seguinte.
 *
 * O IUC (Decreto-Lei 161/2026, em vigor a 1/1/2027):
 *  - até 2026 paga-se até ao fim do mês da matrícula, que é o da inspeção;
 *  - em 2027, até ao fim de outubro (ou julho, a 1.ª prestação, quando o total
 *    da empresa passa de 500 €: o administrador escolhe em Integrações);
 *  - de 2028 em diante, até ao fim de abril.
 *
 * As datas são sempre «AAAA-MM-DD», sem horas nem fusos.
 */

export type Iuc2027Month = 7 | 10;
export const DEFAULT_IUC_2027_MONTH: Iuc2027Month = 10;

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Uma data que existe mesmo (31 de fevereiro não passa). */
export function isIsoDay(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DAY.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Hoje, em Lisboa. */
export function todayLisbon(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(now);
}

export function endOfMonth(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

const yearOf = (day: string) => Number(day.slice(0, 4));
const monthOf = (day: string) => Number(day.slice(5, 7));

/** O prazo geral de um ano com as regras novas (2027 em diante). */
function fixedIuc(year: number, month2027: Iuc2027Month): string {
  return year <= 2027 ? endOfMonth(2027, month2027) : endOfMonth(year, 4);
}

/** O próximo prazo do IUC a partir de hoje, com a data da inspeção se houver. */
export function suggestIuc(
  today: string,
  inspection: string | null | undefined,
  month2027: Iuc2027Month = DEFAULT_IUC_2027_MONTH,
): string {
  if (isIsoDay(inspection) && yearOf(inspection) <= 2026) {
    const due = endOfMonth(yearOf(inspection), monthOf(inspection));
    if (due >= today) return due;
  }
  const year = Math.max(yearOf(today), 2027);
  const due = fixedIuc(year, month2027);
  return due >= today ? due : fixedIuc(year + 1, month2027);
}

/** Depois de pago: o prazo do ano seguinte. */
export function nextIucAfter(due: string, month2027: Iuc2027Month = DEFAULT_IUC_2027_MONTH): string {
  const year = yearOf(due) + 1;
  return year <= 2026 ? endOfMonth(year, monthOf(due)) : fixedIuc(year, month2027);
}

/**
 * Só se dá como pago o que é deste ano ou está em atraso. O do ano que vem
 * ainda não se paga, e assim carregar duas vezes não salta um ano.
 */
export function canMarkIucPaid(due: string | null | undefined, today: string): boolean {
  return isIsoDay(due) && yearOf(due) <= yearOf(today);
}

/** A sugestão para a próxima inspeção: daqui a um ano (pode corrigir-se). */
export function suggestNextInspection(today: string): string {
  const year = yearOf(today) + 1;
  const same = `${year}${today.slice(4)}`;
  return isIsoDay(same) ? same : endOfMonth(year, monthOf(today));
}

export type DeadlineState = "late" | "soon" | "ok";

/** Em atraso, a vencer até ao fim deste mês ou nos próximos 14 dias, ou longe. */
export function deadlineState(due: string | null | undefined, today: string): DeadlineState | null {
  if (!isIsoDay(due)) return null;
  if (due < today) return "late";
  const in14 = new Date(`${today}T00:00:00Z`);
  in14.setUTCDate(in14.getUTCDate() + 14);
  const limit = [endOfMonth(yearOf(today), monthOf(today)), in14.toISOString().slice(0, 10)].sort()[1]!;
  return due <= limit ? "soon" : "ok";
}

/** «31/10/2027». */
export function formatDay(day: string): string {
  return day.split("-").reverse().join("/");
}
