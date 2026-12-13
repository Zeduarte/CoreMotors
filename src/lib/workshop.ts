import { getAllowedVehicleTypes } from "@/lib/vehicle-context";
import { showsInWorkshop, type VehicleType } from "@/lib/vehicle-categories";
import "server-only";
import { createClient } from "@/lib/supabase/server";
import { coverImage } from "@/lib/mappers";
import { allRows } from "@/lib/pagination";
import { getCurrentProfile } from "@/lib/admin-queries";
import { publicMediaUrl } from "@/lib/storage";
import type { CarWithMedia, VehicleTaskRow } from "@/lib/supabase/database.types";
import { isWorkshopPurpose, type WorkshopPurpose } from "@/lib/workshop-purpose";

/** Viatura como o mecânico a vê: identificação + capa + horas registadas. */
export interface WorkshopVehicle {
  id: string;
  vehicleType: VehicleType;
  make: string;
  model: string;
  plate: string | null;
  status: string;
  cover: { src: string; alt: string };
  totalHours: number;
  logCount: number;
  /** Porque está na oficina (venda, garantia, reparação externa). */
  purpose: WorkshopPurpose;
  /** Quando entrou (ISO), se se sabe. */
  enteredAt: string | null;
}

interface OpenVisit {
  car_id: string;
  purpose: string;
  entered_at: string;
}

/**
 * As entradas abertas na oficina (0063). null = tabela por criar: aí está na
 * oficina quem tem o estado «Na oficina», como antes.
 */
async function openVisits(db: Db): Promise<Map<string, OpenVisit> | null> {
  try {
    const rows = await allRows((a, b) =>
      db.from("workshop_visits").select("car_id, purpose, entered_at").is("left_at", null).order("id").range(a, b),
    );
    return new Map(rows.map((r) => [r.car_id, r]));
  } catch (e) {
    console.error("openVisits:", e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * Lista as viaturas que estão na oficina, com o total de horas registadas. Ao
 * ser dada como preparada, a viatura sai daqui e passa para Viaturas. Só
 * identificação + capa — o mecânico não edita a ficha.
 *
 * Nada de ler tabelas inteiras: a API corta cada pedido em 1000 linhas, e os
 * registos de horas passam disso depressa — os totais ficavam errados.
 */
export async function getWorkshopVehicles(): Promise<WorkshopVehicle[]> {
  const supabase = await createClient();
  // Carros e motas na mesma oficina.
  const types = await getAllowedVehicleTypes();
  const visits = await openVisits(supabase);
  const cols = "id, vehicle_type, make, model, license_plate, status, car_media(storage_path, is_cover, kind, position, alt)";
  let cars: CarWithMedia[];
  try {
    if (visits) {
      // Na oficina = com uma entrada aberta (uma vendida em garantia continua «Vendida»).
      const ids = [...visits.keys()];
      cars = [];
      for (let i = 0; i < ids.length; i += 200) {
        const part = (await allRows((a, b) =>
          supabase.from("cars").select(cols).in("vehicle_type", types).in("id", ids.slice(i, i + 200)).order("id").range(a, b),
        )) as unknown as CarWithMedia[];
        cars.push(...part);
      }
    } else {
      cars = (await allRows((a, b) =>
        supabase
          .from("cars")
          .select(cols)
          .in("vehicle_type", types)
          .eq("status", "workshop")
          .order("updated_at", { ascending: false })
          .order("id")
          .range(a, b),
      )) as unknown as CarWithMedia[];
      cars = cars.filter((c) => showsInWorkshop(c.status));
    }
  } catch (e) {
    // Sem a migração 0027 o estado "workshop" não existe — e então também
    // não há viaturas na oficina.
    console.error("getWorkshopVehicles:", e instanceof Error ? e.message : e);
    return [];
  }

  const totals = await workshopTotals(cars.map((c) => c.id));
  return cars
    .map((c) => {
      const v = visits?.get(c.id);
      return {
        id: c.id,
        vehicleType: c.vehicle_type ?? "car",
        make: c.make,
        model: c.model,
        plate: c.license_plate,
        status: c.status,
        cover: coverImage(c),
        totalHours: Math.round((totals.get(c.id)?.hours ?? 0) * 100) / 100,
        logCount: totals.get(c.id)?.count ?? 0,
        purpose: isWorkshopPurpose(v?.purpose) ? v.purpose : ("sale" as const),
        enteredAt: v?.entered_at ?? null,
      };
    })
    .sort((a, b) => (b.enteredAt ?? "").localeCompare(a.enteredAt ?? ""));
}

/** Uma passagem pela oficina já terminada (o histórico). */
export interface WorkshopHistoryItem {
  visitId: string;
  carId: string;
  vehicleType: VehicleType;
  make: string;
  model: string;
  plate: string | null;
  status: string;
  purpose: WorkshopPurpose;
  enteredAt: string;
  leftAt: string;
}

/** As passagens pela oficina terminadas, das mais recentes (até `limit`). */
export async function getWorkshopHistory(limit = 300): Promise<WorkshopHistoryItem[]> {
  const supabase = await createClient();
  const types = await getAllowedVehicleTypes();
  const { data: visits, error } = await supabase
    .from("workshop_visits")
    .select("id, car_id, purpose, entered_at, left_at")
    .not("left_at", "is", null)
    .order("left_at", { ascending: false })
    .limit(limit);
  if (error || !visits?.length) {
    if (error) console.error("getWorkshopHistory:", error.message);
    return [];
  }
  const ids = [...new Set(visits.map((v) => v.car_id))];
  const { data: cars } = await supabase
    .from("cars")
    .select("id, vehicle_type, make, model, license_plate, status")
    .in("vehicle_type", types)
    .in("id", ids);
  const byId = new Map((cars ?? []).map((c) => [c.id, c]));
  return visits.flatMap((v) => {
    const c = byId.get(v.car_id);
    if (!c || !v.left_at) return [];
    return [{
      visitId: v.id,
      carId: c.id,
      vehicleType: (c.vehicle_type ?? "car") as VehicleType,
      make: c.make,
      model: c.model,
      plate: c.license_plate,
      status: c.status,
      purpose: isWorkshopPurpose(v.purpose) ? v.purpose : "sale",
      enteredAt: v.entered_at,
      leftAt: v.left_at,
    }];
  });
}

/** Viatura que pode voltar à oficina (vendida, rascunho, preparada, entregue). */
export interface WorkshopCandidate {
  id: string;
  label: string;
  status: string;
}

export async function getWorkshopCandidates(): Promise<WorkshopCandidate[]> {
  const supabase = await createClient();
  const types = await getAllowedVehicleTypes();
  const [rows, visits] = await Promise.all([
    allRows((a, b) =>
      supabase
        .from("cars")
        .select("id, make, model, license_plate, status")
        .in("vehicle_type", types)
        .in("status", ["sold", "draft", "prepared", "workshop"])
        .order("updated_at", { ascending: false })
        .order("id")
        .range(a, b),
    ).catch(() => [] as { id: string; make: string; model: string; license_plate: string | null; status: string }[]),
    openVisits(supabase),
  ]);
  if (!visits) return [];
  return rows
    .filter((c) => !visits.has(c.id))
    .map((c) => ({
      id: c.id,
      status: c.status,
      label: [c.make, c.model !== "—" ? c.model : "", c.license_plate ? `· ${c.license_plate}` : ""].filter(Boolean).join(" "),
    }));
}

/** Veículo que se pode escolher ao registar horas ou material. */
export interface PickableVehicle {
  id: string;
  label: string;
  inWorkshop: boolean;
}

/**
 * Para os formulários de horas e material: primeiro os que estão na oficina,
 * depois os do stand (por vender).
 */
export async function getPickableVehicles(): Promise<PickableVehicle[]> {
  const supabase = await createClient();
  const types = await getAllowedVehicleTypes();
  const [rows, visits] = await Promise.all([
    allRows((a, b) =>
      supabase
        .from("cars")
        .select("id, make, model, license_plate, status")
        .in("vehicle_type", types)
        .in("status", ["workshop", "draft", "prepared", "published", "reserved", "sold"])
        .order("updated_at", { ascending: false })
        .order("id")
        .range(a, b),
    ).catch(() => [] as { id: string; make: string; model: string; license_plate: string | null; status: string }[]),
    openVisits(supabase),
  ]);
  const label = (c: { make: string; model: string; license_plate: string | null }) =>
    [c.make, c.model !== "—" ? c.model : "", c.license_plate ? `· ${c.license_plate}` : ""].filter(Boolean).join(" ");
  const inWorkshop = (c: { id: string; status: string }) => (visits ? visits.has(c.id) : c.status === "workshop");
  return rows
    // Vendidas e entregues só enquanto estão na oficina.
    .filter((c) => inWorkshop(c) || !["sold", "workshop"].includes(c.status))
    .map((c) => ({ id: c.id, label: label(c), inWorkshop: inWorkshop(c) }))
    .sort((a, b) => Number(b.inWorkshop) - Number(a.inWorkshop));
}

/**
 * Horas e número de registos por viatura. Somados na base de dados (vista
 * da 0046); sem ela, lê-se página a página.
 */
async function workshopTotals(
  carIds: string[],
): Promise<Map<string, { hours: number; count: number }>> {
  const totals = new Map<string, { hours: number; count: number }>();
  if (!carIds.length) return totals;
  const supabase = await createClient();
  try {
    const rows = await allRows((a, b) =>
      supabase
        .from("vehicle_task_totals")
        .select("car_id, total_hours, log_count")
        .in("car_id", carIds)
        .order("car_id")
        .range(a, b),
    );
    for (const r of rows) {
      totals.set(r.car_id, { hours: Number(r.total_hours) || 0, count: Number(r.log_count) || 0 });
    }
    return totals;
  } catch {
    // Migração 0046 por aplicar: soma-se aqui, sem perder linhas.
  }
  const logs = await allRows((a, b) =>
    supabase.from("vehicle_tasks").select("car_id, hours").in("car_id", carIds).order("id").range(a, b),
  ).catch((e: unknown) => {
    console.error("workshopTotals:", e instanceof Error ? e.message : e);
    return [] as { car_id: string; hours: number }[];
  });
  for (const l of logs) {
    const t = totals.get(l.car_id) ?? { hours: 0, count: 0 };
    t.hours += Number(l.hours || 0);
    t.count += 1;
    totals.set(l.car_id, t);
  }
  return totals;
}

type Db = Awaited<ReturnType<typeof createClient>>;

/**
 * `me` pode corrigir/apagar as horas registadas por `author`? As próprias,
 * sempre; as dos outros, quem está acima na hierarquia (a regra da base de
 * dados, 0046). Sem essa migração, só o administrador mexe nas dos outros.
 */
export async function canManageHoursOf(
  db: Db,
  me: { id: string; role: string },
  author: string | null,
): Promise<boolean> {
  if (author && author === me.id) return true;
  const { data, error } = await db.rpc("can_manage_hours_of", { target: author });
  if (error) return me.role === "admin";
  return data === true;
}

/** Custo (peça/material) lançado numa viatura. */
export interface WorkshopCost {
  id: string;
  category: string;
  description: string;
  amount: number;
  incurred_on: string;
  created_by: string | null;
  /** 0063: vem do material da oficina (corrige-se lá). */
  material_id?: string | null;
}

/** Custos de material da viatura (para o mecânico ver o que já lançou). */
export async function getWorkshopCosts(carId: string): Promise<WorkshopCost[]> {
  const supabase = await createClient();
  const read = (cols: string) =>
    supabase.from("vehicle_costs").select(cols).eq("car_id", carId).order("incurred_on", { ascending: false });
  let { data, error } = await read("id, category, description, amount, incurred_on, created_by, material_id");
  // Sem a 0063 não há `material_id`.
  if (error && /material_id/.test(error.message)) ({ data, error } = await read("id, category, description, amount, incurred_on, created_by"));
  if (error) {
    // Migração 0017 por aplicar / sem permissão — não bloqueia a página.
    console.error("getWorkshopCosts:", error.message);
    return [];
  }
  return (data ?? []) as unknown as WorkshopCost[];
}

export interface WorkshopVehicleDetail {
  id: string;
  make: string;
  model: string;
  variant: string | null;
  year: number | null;
  plate: string | null;
  status: string;
  photos: { src: string; alt: string }[];
  logs: VehicleTaskRow[];
  /** Ids dos registos que quem vê pode fechar ou apagar. */
  manageable: string[];
  /** Hora de fim do registo mais recente (HH:MM) — default do próximo início. */
  lastEnd: string | null;
  vehicleType: VehicleType;
  /** O motivo da entrada aberta; null = não está na oficina agora. */
  purpose: WorkshopPurpose | null;
  /** As passagens pela oficina, da mais recente. */
  visits: { id: string; purpose: WorkshopPurpose; enteredAt: string; leftAt: string | null }[];
  /** As fotografias, para as gerir (só com o estado «Na oficina»). */
  media: { id: string; storage_path: string; kind: "image" | "video"; alt: string; is_cover: boolean; position: number }[];
}

/** Detalhe de uma viatura para a oficina: fotos (só ver) + registos de horas. */
export async function getWorkshopVehicle(
  id: string,
): Promise<WorkshopVehicleDetail | null> {
  const supabase = await createClient();
  const types = await getAllowedVehicleTypes();
  const [{ data: car }, logRows, me, { data: visitRows }] = await Promise.all([
    supabase.from("cars").select("*, car_media(*)").in("vehicle_type", types).eq("id", id).maybeSingle(),
    allRows((a, b) =>
      supabase
        .from("vehicle_tasks")
        .select("*")
        .eq("car_id", id)
        .order("work_date", { ascending: false })
        .order("start_time", { ascending: false })
        .order("id")
        .range(a, b),
    ).catch((e: unknown) => {
      console.error("getWorkshopVehicle:", e instanceof Error ? e.message : e);
      return [];
    }),
    getCurrentProfile(),
    supabase
      .from("workshop_visits")
      .select("id, purpose, entered_at, left_at")
      .eq("car_id", id)
      .order("entered_at", { ascending: false }),
  ]);
  if (!car) return null;
  const c = car as unknown as CarWithMedia;
  const logs = logRows as VehicleTaskRow[];

  // Que registos quem está a ver pode fechar/apagar (o RLS volta a decidir).
  const autores = [...new Set(logs.map((l) => l.created_by))];
  const pode = new Map(
    await Promise.all(
      autores.map(async (a) => [a, !!me && (await canManageHoursOf(supabase, me, a))] as const),
    ),
  );
  const manageable = logs.filter((l) => pode.get(l.created_by)).map((l) => l.id);

  // O registo mais recente (lista já ordenada) dá o "último fim" para prefill.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(new Date());
  const lastWithEnd = logs.find((l) => l.end_time && l.work_date === today);
  const lastEnd = lastWithEnd?.end_time ? lastWithEnd.end_time.slice(0, 5) : null;

  const photos = (c.car_media ?? [])
    .filter((m) => m.kind === "image")
    .sort((a, b) => Number(b.is_cover) - Number(a.is_cover) || a.position - b.position)
    .map((m) => ({
      src: publicMediaUrl(m.storage_path),
      alt: m.alt || `${c.make} ${c.model}`,
    }));

  return {
    id: c.id,
    make: c.make,
    model: c.model,
    variant: c.variant,
    year: c.year,
    plate: c.license_plate,
    status: c.status,
    photos,
    logs,
    manageable,
    lastEnd,
    vehicleType: (c.vehicle_type ?? "car") as VehicleType,
    ...visitInfo(visitRows ?? [], c.status),
    media: (c.car_media ?? [])
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((m) => ({ id: m.id, storage_path: m.storage_path, kind: m.kind, alt: m.alt ?? "", is_cover: m.is_cover, position: m.position })),
  };
}

function visitInfo(
  rows: { id: string; purpose: string; entered_at: string; left_at: string | null }[],
  status: string,
): Pick<WorkshopVehicleDetail, "purpose" | "visits"> {
  const visits = rows.map((r) => ({
    id: r.id,
    purpose: isWorkshopPurpose(r.purpose) ? r.purpose : ("sale" as const),
    enteredAt: r.entered_at,
    leftAt: r.left_at,
  }));
  const open = visits.find((v) => !v.leftAt);
  // Sem a 0063 (sem entradas), está na oficina quem tem o estado «Na oficina».
  const purpose = open ? open.purpose : !rows.length && status === "workshop" ? "sale" : null;
  return { purpose, visits };
}
