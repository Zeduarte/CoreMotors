"use server";

import { z } from "zod";
import { revalidatePublic } from "@/lib/public-cache";
import { createClient } from "@/lib/supabase/server";
import { requireSection } from "@/lib/guard";
import { canManageHoursOf } from "@/lib/workshop";
import { carTypesError } from "@/lib/vehicle-access";

export interface MaterialResult {
  ok: boolean;
  error?: string;
}

const schema = z.object({
  id: z.string().uuid().optional(),
  // "oficina" = material da oficina/stand (sem viatura).
  car: z.union([z.literal("oficina"), z.string().uuid()], { message: "Escolha a viatura ou «Oficina»" }),
  partner: z.string().trim().min(1, "Indique o parceiro onde foi buscar").max(120),
  description: z.string().trim().min(1, "Descreva o material").max(500),
  quantity: z.coerce.number().positive("Quantidade inválida").max(100000).default(1),
  amount: z.coerce.number().positive("Indique um valor maior que zero").max(9999999),
  bought_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida"),
});

type Db = Awaited<ReturnType<typeof createClient>>;

/** O parceiro com este nome (sem olhar a maiúsculas); cria-o se for novo. */
async function partnerId(db: Db, name: string): Promise<string | null> {
  const clean = name.replace(/\s+/g, " ").trim();
  const { data: found } = await db.from("partners").select("id, name").ilike("name", clean.replace(/[%_]/g, "\\$&"));
  const hit = found?.find((p) => p.name.trim().toLowerCase() === clean.toLowerCase());
  if (hit) return hit.id;
  const { data, error } = await db.from("partners").insert({ name: clean }).select("id").single();
  if (error) {
    // Outro colega criou-o no mesmo instante.
    const { data: again } = await db.from("partners").select("id, name").ilike("name", clean.replace(/[%_]/g, "\\$&"));
    return again?.[0]?.id ?? null;
  }
  return data.id;
}

function revalidate(carIds: (string | null)[]) {
  revalidatePublic("/admin/oficina/material");
  for (const c of new Set(carIds)) {
    if (!c) continue;
    revalidatePublic(`/admin/oficina/${c}`);
    revalidatePublic(`/admin/financeiro/${c}`);
  }
  revalidatePublic("/admin/financeiro");
}

/**
 * Regista ou corrige material comprado: sempre com o parceiro e associado a
 * uma viatura ou à oficina. O de uma viatura entra também nos custos dela
 * (a base de dados trata disso).
 */
export async function saveMaterial(formData: FormData): Promise<MaterialResult> {
  const me = await requireSection("oficina");
  const parsed = schema.safeParse({
    id: formData.get("id") || undefined,
    car: formData.get("car") ?? "",
    partner: formData.get("partner") ?? "",
    description: formData.get("description") ?? "",
    quantity: formData.get("quantity") || 1,
    amount: formData.get("amount"),
    bought_on: formData.get("bought_on"),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const v = parsed.data;
  const carId = v.car === "oficina" ? null : v.car;

  const db = await createClient();
  let before: string | null = null;
  if (v.id) {
    const { data: cur } = await db.from("workshop_materials").select("car_id, created_by").eq("id", v.id).maybeSingle();
    if (!cur) return { ok: false, error: "Registo não encontrado." };
    if (!(await canManageHoursOf(db, me, cur.created_by))) return { ok: false, error: "Só pode corrigir o material que registou." };
    before = cur.car_id;
  }
  const cars = [before, carId].filter((x): x is string => !!x);
  if (cars.length) {
    const denied = await carTypesError(db, me, [...new Set(cars)]);
    if (denied) return { ok: false, error: denied };
  }

  const partner = await partnerId(db, v.partner);
  if (!partner) return { ok: false, error: "Não foi possível guardar o parceiro. Aplique a migração 0063 no Supabase." };

  const row = {
    car_id: carId,
    partner_id: partner,
    description: v.description,
    quantity: v.quantity,
    amount: v.amount,
    bought_on: v.bought_on,
  };
  const { data, error } = v.id
    ? await db.from("workshop_materials").update(row).eq("id", v.id).select("id")
    : await db.from("workshop_materials").insert({ ...row, created_by: me.id }).select("id");
  if (error || !data?.length) {
    if (error) console.error("saveMaterial:", error.message);
    return {
      ok: false,
      error: error && /workshop_materials|does not exist|schema cache/i.test(error.message)
        ? "Falta aplicar a migração 0063 no Supabase."
        : "Não foi possível guardar o material.",
    };
  }
  revalidate([before, carId]);
  return { ok: true };
}

export async function deleteMaterial(id: string): Promise<MaterialResult> {
  const me = await requireSection("oficina");
  if (!z.string().uuid().safeParse(id).success) return { ok: false, error: "Registo inválido." };
  const db = await createClient();
  const { data: cur } = await db.from("workshop_materials").select("car_id, created_by").eq("id", id).maybeSingle();
  if (!cur) return { ok: false, error: "Registo não encontrado." };
  if (!(await canManageHoursOf(db, me, cur.created_by))) return { ok: false, error: "Só pode apagar o material que registou." };
  const { data, error } = await db.from("workshop_materials").delete().eq("id", id).select("id");
  if (error || !data?.length) return { ok: false, error: "Não foi possível apagar." };
  revalidate([cur.car_id]);
  return { ok: true };
}
