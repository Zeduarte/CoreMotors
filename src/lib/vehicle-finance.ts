import { createClient } from "@/lib/supabase/server";
import { daysInStock, margin } from "@/lib/operations";
import type { Database } from "@/lib/supabase/database.types";

export type VehicleCostRow = Database["public"]["Tables"]["vehicle_costs"]["Row"];

/**
 * Tudo o que os Custos e margens de UMA viatura precisam: compra, despesas,
 * mão de obra da oficina (horas × valor/hora) e as margens. Partilhado pela
 * ficha da viatura e pela página de Custos.
 */
export async function getVehicleFinance(carId: string, price: number | null) {
  const db = await createClient();
  const [{ data: finance, error }, { data: costs, error: costError }, { data: tasks }, { data: settings }] = await Promise.all([
    db.from("vehicle_financials").select("*").eq("car_id", carId).maybeSingle(),
    db.from("vehicle_costs").select("*").eq("car_id", carId).order("incurred_on", { ascending: false }),
    db.from("vehicle_tasks").select("hours").eq("car_id", carId),
    db.from("site_settings").select("workshop_hourly_rate").eq("id", 1).maybeSingle(),
  ]);
  if (error || costError) throw new Error("Não foi possível carregar os custos.");

  const expenses = (costs ?? []) as VehicleCostRow[];
  const manualCosts = Math.round(expenses.reduce((n, c) => n + Number(c.amount), 0) * 100) / 100;
  const workshopHours = Math.round((tasks ?? []).reduce((n, t) => n + Number(t.hours || 0), 0) * 100) / 100;
  const defaultRate = Number(settings?.workshop_hourly_rate ?? 0) || 0;
  const overrideRate = finance?.hourly_rate_override == null ? null : Number(finance.hourly_rate_override);
  const rate = overrideRate ?? defaultRate;
  const labourCost = Math.round(workshopHours * rate * 100) / 100;
  const total = Math.round((manualCosts + labourCost) * 100) / 100;
  const purchase = finance?.purchase_price == null ? null : Number(finance.purchase_price);
  const sale = finance?.sale_price == null ? null : Number(finance.sale_price);

  return {
    acquiredOn: (finance?.acquired_on as string | null) ?? null,
    soldOn: (finance?.sold_on as string | null) ?? null,
    purchase,
    sale,
    expenses,
    manualCosts,
    workshopHours,
    defaultRate,
    overrideRate,
    rate,
    labourCost,
    total,
    expected: margin(purchase, total, price),
    actual: margin(purchase, total, sale),
    days: daysInStock(finance?.acquired_on ?? null, finance?.sold_on ?? null),
  };
}

export type VehicleFinance = Awaited<ReturnType<typeof getVehicleFinance>>;
