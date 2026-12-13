import { getAdminTipo, getAdminVehicleTypes, getAllowedVehicleTypes } from "@/lib/vehicle-context";
import { TypeFilter, TypeTag, typeChoice, withTipo } from "@/components/admin/TypeFilter";
import Link from "next/link";
import { requireSection } from "@/lib/guard";
import { hasPerk } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import { allRows } from "@/lib/pagination";
import { daysInStock, margin } from "@/lib/operations";
import { formatPrice } from "@/lib/format";
import { WorkshopSettingsForm } from "@/components/admin/WorkshopSettingsForm";
import { PopupButton } from "@/components/admin/Popup";
export const dynamic = "force-dynamic";

export default async function FinancePage({ searchParams }: { searchParams: Promise<{ q?: string; age?: string; tipo?: string }> }) {
  const me = await requireSection("financeiro");
  const seePurchase = hasPerk(me, "aquisicao");
  const seeMargin = hasPerk(me, "margem");
  const grid = ["sm:grid-cols-[1fr_8rem]", "sm:grid-cols-[1fr_8rem_8rem]", "sm:grid-cols-[1fr_8rem_8rem_8rem]"][Number(seePurchase) + Number(seeMargin)];
  const db = await createClient();
  const params = await searchParams;
  const tipo = await getAdminTipo(params.tipo);
  const [types, allowedTypes] = await Promise.all([getAdminVehicleTypes(tipo), getAllowedVehicleTypes()]);
  const mixed = allowedTypes.length > 1;
  const [cars, finances, costs, tasks] = await Promise.all([
    allRows((a, b) => db.from("cars").select("id,make,model,license_plate,price,status,vehicle_type").in("vehicle_type", types).order("id").range(a, b)),
    allRows((a, b) => db.from("vehicle_financials").select("*").order("car_id").range(a, b)),
    allRows((a, b) => db.from("vehicle_costs").select("car_id,amount").order("id").range(a, b)),
    allRows((a, b) => db.from("vehicle_tasks").select("car_id,hours").order("id").range(a, b)),
  ]);
  const { data: settings } = await db.from("site_settings").select("workshop_hourly_rate").eq("id", 1).maybeSingle();
  const rate = Number(settings?.workshop_hourly_rate ?? 0) || 0;

  const rows = cars.map((c) => {
    const f = finances.find((f) => f.car_id === c.id);
    const manual = costs.filter((x) => x.car_id === c.id).reduce((n, x) => n + Number(x.amount), 0);
    const hours = tasks.filter((x) => x.car_id === c.id).reduce((n, x) => n + Number(x.hours || 0), 0);
    const carRate = f?.hourly_rate_override == null ? rate : Number(f.hourly_rate_override);
    const total = manual + Math.round(hours * carRate * 100) / 100;
    const purchase = f?.purchase_price == null ? null : Number(f.purchase_price);
    const actual = margin(purchase, total, f?.sale_price == null ? null : Number(f.sale_price));
    return {
      ...c,
      days: daysInStock(f?.acquired_on ?? null, f?.sold_on ?? null),
      purchase,
      cost: total,
      margin: actual ?? margin(purchase, total, c.price),
      realised: actual != null,
    };
  });
  const q = params.q?.toLowerCase();
  const filtered = rows.filter(
    (c) =>
      (!q || `${c.make} ${c.model} ${c.license_plate ?? ""}`.toLowerCase().includes(q)) &&
      (!params.age || (c.status !== "sold" && (c.days ?? -1) >= Number(params.age))),
  );
  const ageHref = (n?: number) => withTipo("/admin/financeiro", { tipo: params.tipo, q: params.q, ...(n ? { age: String(n) } : {}) }, typeChoice(params.tipo));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Custos e margens</h1>
        {me.role === "admin" && (
          <PopupButton label={`🔧 ${formatPrice(rate)}/h`} title="Mão de obra — valor por hora">
            <WorkshopSettingsForm initialRate={rate} bare />
          </PopupButton>
        )}
      </div>
      <TypeFilter value={typeChoice(tipo)} allowed={allowedTypes} hrefFor={(c) => withTipo("/admin/financeiro", params, c)} />

      <form className="flex gap-2">
        <input aria-label="Pesquisar viatura ou matrícula" className="field flex-1" name="q" defaultValue={params.q} placeholder="Pesquisar viatura ou matrícula" />
        {params.age && <input type="hidden" name="age" value={params.age} />}
        {params.tipo && <input type="hidden" name="tipo" value={params.tipo} />}
        <button className="btn-primary">Procurar</button>
      </form>

      <div className="flex flex-wrap gap-2 text-sm">
        <Link href={ageHref()} className={`rounded-full px-3 py-1.5 ${!params.age ? "bg-accent text-ink" : "bg-white/5 text-paper/70 hover:bg-white/10"}`}>
          Todas
        </Link>
        {[30, 60, 90].map((n) => (
          <Link
            key={n}
            href={ageHref(n)}
            className={`rounded-full px-3 py-1.5 ${params.age === String(n) ? "bg-accent text-ink" : "bg-white/5 text-paper/70 hover:bg-white/10"}`}
          >
            {n}+ dias · {rows.filter((c) => c.status !== "sold" && (c.days ?? -1) >= n).length}
          </Link>
        ))}
      </div>

      <ul className="card divide-y divide-white/10 overflow-hidden">
        <li className={`hidden gap-3 px-4 py-2 text-xs uppercase tracking-wider text-paper/40 sm:grid ${grid}`}>
          <span>Viatura</span>
          {seePurchase && <span className="text-right">Compra</span>}
          <span className="text-right">Despesas</span>
          {seeMargin && <span className="text-right">Margem</span>}
        </li>
        {filtered.map((c) => (
          <li key={c.id}>
            <Link
              href={`/admin/financeiro/${c.id}`}
              className={`grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-3 transition-colors hover:bg-white/5 ${grid}`}
            >
              <span className="min-w-0">
                <span className="flex items-center gap-2 font-medium">
                  <span className="truncate">
                    {c.make} {c.model}
                  </span>
                  {mixed && <TypeTag type={c.vehicle_type} />}
                </span>
                <span className="block text-xs text-paper/50">
                  {c.license_plate}
                  {c.days != null && ` · ${c.days} dias`}
                </span>
              </span>
              {seePurchase && <span className="hidden text-right sm:block">{c.purchase == null ? <Muted /> : formatPrice(c.purchase)}</span>}
              <span className={seeMargin ? "hidden text-right sm:block" : "text-right"}>{c.cost ? formatPrice(c.cost) : <Muted />}</span>
              {seeMargin && (
  <span className="text-right">
                  {c.margin == null ? (
                    <Muted />
                  ) : (
                    <span className={c.margin >= 0 ? "font-semibold text-emerald-300" : "font-semibold text-red-300"}>
                      {formatPrice(c.margin)}
                    </span>
                  )}
                  {c.realised && <span className="block text-[10px] uppercase tracking-wider text-paper/40">vendida</span>}
                </span>
              )}
            </Link>
          </li>
        ))}
        {!filtered.length && <li className="p-6 text-paper/50">Sem viaturas para estes filtros.</li>}
      </ul>
    </div>
  );
}

function Muted() {
  return <span className="text-paper/30">—</span>;
}
