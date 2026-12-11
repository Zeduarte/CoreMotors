"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { z } from "zod";
import { getIuc2027Month } from "@/lib/deadline-queries";
import { requireSection } from "@/lib/guard";
import { PUBLIC_DATA_TAG } from "@/lib/public-cache";
import { createClient } from "@/lib/supabase/server";
import { canUseVehicleType, CAR_NOT_FOUND, VEHICLE_TYPE_DENIED } from "@/lib/vehicle-access";
import { canMarkIucPaid, formatDay, isIsoDay, nextIucAfter, todayLisbon } from "@/lib/vehicle-deadlines";

/** Prazos das viaturas: IUC pago, inspeção feita e o mês do IUC em 2027 (0061). */

export interface DeadlineResult {
  ok: boolean;
  error?: string;
  message?: string;
  /** Como ficaram as datas (numa viatura só), para a ficha aberta as mostrar. */
  iuc_due?: string;
  last_inspection?: string;
  next_inspection?: string;
}

const MISSING = "Falta aplicar a migração 0061_iuc_inspecao.sql.";
function saveError(message: string): string {
  console.error("prazos:", message);
  return /next_inspection|iuc_due|iuc_paid_on|iuc_2027_month/.test(message) ? MISSING : "Não foi possível guardar.";
}

/**
 * IUC pago, numa ou em várias viaturas: o prazo passa para o ano seguinte. As
 * que não têm prazo, ou cujo prazo já é do ano que vem, ficam como estavam e o
 * resumo diz porquê.
 */
export async function markIucPaid(ids: string[]): Promise<DeadlineResult> {
  const me = await requireSection("carros");
  const parsed = z.array(z.string().uuid()).min(1).max(500).safeParse([...new Set(ids)]);
  if (!parsed.success) return { ok: false, error: "Escolha pelo menos uma viatura." };
  const db = await createClient();
  const { data: cars, error } = await db
    .from("cars")
    .select("id, make, model, vehicle_type, iuc_due")
    .in("id", parsed.data);
  if (error) return { ok: false, error: saveError(error.message) };
  if (!cars?.length) return { ok: false, error: CAR_NOT_FOUND };

  const today = todayLisbon();
  const month = await getIuc2027Month();
  const refused: string[] = [];
  let paid = 0;
  let next: string | undefined;
  for (const car of cars) {
    const label = `${car.make} ${car.model}`.trim();
    if (!canUseVehicleType(me, car.vehicle_type)) {
      refused.push(`${label}: ${VEHICLE_TYPE_DENIED}`);
      continue;
    }
    if (!car.iuc_due) {
      refused.push(`${label}: sem data limite do IUC.`);
      continue;
    }
    if (!canMarkIucPaid(car.iuc_due, today)) {
      refused.push(`${label}: o próximo só se paga em ${formatDay(car.iuc_due)}.`);
      continue;
    }
    const due = nextIucAfter(car.iuc_due, month);
    // Com a data lida na condição: dois cliques ao mesmo tempo não avançam dois anos.
    const { data: saved, error: failed } = await db
      .from("cars")
      .update({ iuc_due: due, iuc_paid_on: today })
      .eq("id", car.id)
      .eq("iuc_due", car.iuc_due)
      .select("id");
    if (failed || !saved?.length) {
      refused.push(`${label}: ${failed ? saveError(failed.message) : "a data mudou entretanto; atualize a página."}`);
      continue;
    }
    paid += 1;
    next = due;
  }
  if (paid) revalidatePath("/admin/carros");
  const done = paid === 1 && cars.length === 1
    ? `IUC pago. O próximo é até ${formatDay(next!)}.`
    : `IUC pago em ${paid} ${paid === 1 ? "viatura" : "viaturas"}.`;
  if (!refused.length) return { ok: true, message: done, ...(cars.length === 1 ? { iuc_due: next } : {}) };
  return { ok: false, error: `${paid ? `${done} Ficaram como estavam — ` : ""}${refused.join(" ")}` };
}

/** Inspeção feita hoje; `next` é a data da próxima (vazia = ainda não se sabe). */
export async function markInspectionDone(id: string, next: string): Promise<DeadlineResult> {
  const me = await requireSection("carros");
  if (!z.string().uuid().safeParse(id).success) return { ok: false, error: CAR_NOT_FOUND };
  const today = todayLisbon();
  if (next && (!isIsoDay(next) || next <= today))
    return { ok: false, error: "A próxima inspeção tem de ser uma data depois de hoje." };
  const db = await createClient();
  const { data: car } = await db.from("cars").select("id, vehicle_type").eq("id", id).maybeSingle();
  if (!car) return { ok: false, error: CAR_NOT_FOUND };
  if (!canUseVehicleType(me, car.vehicle_type)) return { ok: false, error: VEHICLE_TYPE_DENIED };
  const { data: saved, error } = await db
    .from("cars")
    .update({ last_inspection: today, next_inspection: next || null })
    .eq("id", id)
    .select("slug");
  if (error) return { ok: false, error: saveError(error.message) };
  if (!saved?.length) return { ok: false, error: CAR_NOT_FOUND };
  // A última inspeção aparece na ficha pública.
  revalidateTag(PUBLIC_DATA_TAG);
  revalidatePath(`/viaturas/${saved[0]!.slug}`);
  revalidatePath("/admin/carros");
  return {
    ok: true,
    message: next ? `Inspeção registada. A próxima é a ${formatDay(next)}.` : "Inspeção registada, sem data para a próxima.",
    last_inspection: today,
    next_inspection: next,
  };
}

/**
 * O mês do IUC em 2027, para toda a empresa (só administradores). As viaturas
 * que já tinham a outra data de 2027 mudam com ele.
 */
export async function saveIuc2027Month(data: FormData): Promise<{ ok: boolean; error?: string }> {
  const me = await requireSection("integracoes");
  if (me.role !== "admin") return { ok: false, error: "Apenas administradores." };
  const month = Number(data.get("iuc_2027_month"));
  if (month !== 7 && month !== 10) return { ok: false, error: "Escolha julho ou outubro." };
  const db = await createClient();
  const { error } = await db
    .from("notification_settings")
    .update({ iuc_2027_month: month, updated_by: me.id, updated_at: new Date().toISOString() })
    .eq("id", 1)
    .select("id")
    .single();
  if (error) return { ok: false, error: saveError(error.message) };
  const { error: carsError } = await db
    .from("cars")
    .update({ iuc_due: month === 7 ? "2027-07-31" : "2027-10-31" })
    .eq("iuc_due", month === 7 ? "2027-10-31" : "2027-07-31");
  if (carsError) return { ok: false, error: saveError(carsError.message) };
  revalidatePath("/admin/integracoes");
  revalidatePath("/admin/carros");
  return { ok: true };
}
