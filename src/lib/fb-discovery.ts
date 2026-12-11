/**
 * Partilhas · aderir a grupos novos e horários: as regras, sem React nem base
 * de dados.
 *
 * - As palavras-chave e os estados das adesões (e o que é recomendado por dia).
 * - Os horários automáticos.
 */
import { normalizeName } from "@/lib/fb-shares";
import type { FbJoinStatus } from "@/lib/supabase/database.types";

/**
 * Adesões recomendadas por conta do Facebook, em 24 horas. É só uma indicação:
 * não há limite. A Meta não publica um limite; os relatos mais citados falam de
 * bloqueios temporários (cerca de uma semana sem poder aderir) a partir de
 * ~10 grupos por dia. Recomenda-se 5, com margem, contando os que entraram e os
 * pedidos enviados.
 */
export const JOIN_RECOMMENDED_PER_DAY = 5;

/** Grupos que não se voltam a tentar nesta conta. */
export const JOIN_DONE: readonly FbJoinStatus[] = ["joined", "requested", "questions", "member"];

export const JOIN_STATUS_LABEL: Record<FbJoinStatus, string> = {
  joined: "Entrou",
  requested: "Pedido enviado",
  questions: "Tem perguntas",
  member: "Já era membro",
  limited: "Limite do Facebook",
  failed: "Falhou",
};

/** Palavras-chave de uma categoria: separadas por vírgulas ou linhas, sem repetidas. */
export function cleanKeywords(input: string | readonly string[]): string[] {
  const parts = typeof input === "string" ? input.split(/[,;\n]/) : [...input];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const k = String(raw ?? "").replace(/\s+/g, " ").trim();
    const n = normalizeName(k);
    if (n.length < 2 || k.length > 60 || seen.has(n)) continue;
    seen.add(n);
    out.push(k);
    if (out.length >= 30) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Horários
// ---------------------------------------------------------------------------

export const WEEKDAY_SHORT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"] as const;

/** «Seg, Qua, Sex às 18:00» / «Todos os dias às 21:00». */
export function describeSchedule(weekdays: readonly number[], atTime: string): string {
  const days = [...new Set(weekdays)].filter((d) => d >= 0 && d <= 6).sort();
  const order = [1, 2, 3, 4, 5, 6, 0]; // a semana começa à segunda
  const label =
    days.length === 7
      ? "Todos os dias"
      : days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))
        ? "Dias úteis"
        : order.filter((d) => days.includes(d)).map((d) => WEEKDAY_SHORT[d]).join(", ");
  return `${label} às ${atTime}`;
}

export function isValidTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}
