import "server-only";
import { createClient } from "@/lib/supabase/server";
import { allRows } from "@/lib/pagination";
import { getCurrentProfile } from "@/lib/admin-queries";
import { canManageHoursOf } from "@/lib/workshop";

export interface Partner {
  id: string;
  name: string;
}

/** Material comprado, como aparece nas listas. */
export interface MaterialEntry {
  id: string;
  carId: string | null;
  /** «Oficina» quando não é de uma viatura. */
  carLabel: string;
  partnerId: string;
  partnerName: string;
  description: string;
  quantity: number;
  amount: number;
  boughtOn: string;
  createdBy: string | null;
  createdByName: string | null;
}

export interface MaterialFilters {
  from?: string;
  to?: string;
  person?: string;
  partner?: string;
  /** Um id de viatura, ou "oficina" (material sem viatura). */
  car?: string;
  q?: string;
}

export interface MaterialData {
  entries: MaterialEntry[];
  /** Os que quem vê pode corrigir ou apagar. */
  manageable: string[];
  /** A tabela ainda não existe (migração 0063 por aplicar). */
  missingTable: boolean;
}

export async function getPartners(): Promise<Partner[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("partners").select("id, name").order("name");
  if (error) return [];
  return data ?? [];
}

const UUID = /^[0-9a-f-]{36}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Material, com os filtros da página (todos no servidor, página a página). */
export async function getMaterials(f: MaterialFilters = {}): Promise<MaterialData> {
  const supabase = await createClient();
  let rows: {
    id: string;
    car_id: string | null;
    partner_id: string;
    description: string;
    quantity: number;
    amount: number;
    bought_on: string;
    created_by: string | null;
    created_by_name: string | null;
  }[];
  try {
    rows = await allRows((a, b) => {
      let q = supabase
        .from("workshop_materials")
        .select("id, car_id, partner_id, description, quantity, amount, bought_on, created_by, created_by_name");
      if (f.from && DAY.test(f.from)) q = q.gte("bought_on", f.from);
      if (f.to && DAY.test(f.to)) q = q.lte("bought_on", f.to);
      if (f.person && UUID.test(f.person)) q = q.eq("created_by", f.person);
      if (f.partner && UUID.test(f.partner)) q = q.eq("partner_id", f.partner);
      if (f.car === "oficina") q = q.is("car_id", null);
      else if (f.car && UUID.test(f.car)) q = q.eq("car_id", f.car);
      if (f.q?.trim()) q = q.ilike("description", `%${f.q.trim().replace(/[%_,()]/g, " ")}%`);
      return q.order("bought_on", { ascending: false }).order("id").range(a, b);
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const missing = /workshop_materials|does not exist|schema cache/i.test(msg);
    if (!missing) console.error("getMaterials:", msg);
    return { entries: [], manageable: [], missingTable: missing };
  }

  const partnerIds = [...new Set(rows.map((r) => r.partner_id))];
  const carIds = [...new Set(rows.map((r) => r.car_id).filter((x): x is string => !!x))];
  const [partners, cars, me] = await Promise.all([
    partnerIds.length ? supabase.from("partners").select("id, name").in("id", partnerIds).then((r) => r.data ?? []) : [],
    carIds.length
      ? allRows((a, b) => supabase.from("cars").select("id, make, model, license_plate").in("id", carIds).order("id").range(a, b)).catch(() => [])
      : [],
    getCurrentProfile(),
  ]);
  const pName = new Map(partners.map((p) => [p.id, p.name]));
  const cName = new Map(
    cars.map((c) => [c.id, [c.make, c.model !== "—" ? c.model : "", c.license_plate ? `· ${c.license_plate}` : ""].filter(Boolean).join(" ")]),
  );

  const authors = [...new Set(rows.map((r) => r.created_by))];
  const can = new Map(
    await Promise.all(authors.map(async (a) => [a, !!me && (await canManageHoursOf(supabase, me, a))] as const)),
  );

  return {
    entries: rows.map((r) => ({
      id: r.id,
      carId: r.car_id,
      carLabel: r.car_id ? (cName.get(r.car_id) ?? "Viatura") : "Oficina",
      partnerId: r.partner_id,
      partnerName: pName.get(r.partner_id) ?? "—",
      description: r.description,
      quantity: Number(r.quantity) || 1,
      amount: Number(r.amount) || 0,
      boughtOn: r.bought_on,
      createdBy: r.created_by,
      createdByName: r.created_by_name,
    })),
    manageable: rows.filter((r) => can.get(r.created_by)).map((r) => r.id),
    missingTable: false,
  };
}

/** A equipa (id e nome), para os filtros por pessoa: serve a quem não é administrador. */
export async function getStaffNames(): Promise<{ id: string; name: string }[]> {
  const supabase = await createClient();
  const { data } = await supabase.rpc("staff_directory");
  return ((data ?? []) as { id: string; full_name: string }[])
    .map((p) => ({ id: p.id, name: p.full_name || "—" }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt"));
}
