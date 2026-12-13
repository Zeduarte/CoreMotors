import Link from "next/link";
import { requireSection } from "@/lib/guard";
import { getWorkshopCandidates, getWorkshopHistory, getWorkshopVehicles } from "@/lib/workshop";
import { WorkshopActions, WorkshopList } from "@/components/admin/WorkshopList";
import { PurposeBadge } from "@/components/admin/PurposeBadge";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { TypeTag } from "@/components/admin/TypeFilter";
import { FilterBar } from "@/components/admin/FilterBar";
import { getActiveVehicleTypes, getAllowedVehicleTypes } from "@/lib/vehicle-context";
import { getBranding } from "@/lib/queries";
import { isWorkshopPurpose, purposeLabel, WORKSHOP_PURPOSES } from "@/lib/workshop-purpose";
import type { CarStatus } from "@/lib/supabase/database.types";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ vista?: string; motivo?: string; tipo?: string; q?: string }>;

const dia = (iso: string) =>
  new Date(iso).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", year: "numeric" });

/**
 * Oficina → Veículos: as viaturas que estão na oficina (para venda, em
 * garantia ou em reparação externa) e o histórico das que já saíram.
 */
export default async function OficinaPage({ searchParams }: { searchParams: SearchParams }) {
  await requireSection("oficina");
  const sp = await searchParams;
  const history = sp.vista === "historico";
  const motivo = isWorkshopPurpose(sp.motivo) ? sp.motivo : "";
  const tipo = sp.tipo === "car" || sp.tipo === "motorcycle" ? sp.tipo : "";
  const q = (sp.q ?? "").trim().toLowerCase();

  const [vehicles, past, candidates, allowedTypes, activeTypes, branding] = await Promise.all([
    history ? Promise.resolve([]) : getWorkshopVehicles(),
    history ? getWorkshopHistory() : Promise.resolve([]),
    getWorkshopCandidates(),
    getAllowedVehicleTypes(),
    getActiveVehicleTypes(),
    getBranding(),
  ]);
  const stand = branding.companyName;
  const matches = (v: { purpose: string; vehicleType: string; make: string; model: string; plate: string | null }) =>
    (!motivo || v.purpose === motivo) &&
    (!tipo || v.vehicleType === tipo) &&
    (!q || `${v.make} ${v.model} ${v.plate ?? ""}`.toLowerCase().includes(q));
  const shown = vehicles.filter(matches);
  const shownPast = past.filter(matches);
  const filtered = !!(motivo || tipo || q);
  const base = history ? "/admin/oficina?vista=historico" : "/admin/oficina";

  return (
    <>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-paper">Oficina · Veículos</h1>
          <p className="mt-1 text-sm text-paper/50">
            As viaturas na oficina: para venda no {stand}, em garantia ou em reparação externa. As de venda, quando
            estão prontas, dão-se como preparadas e passam para Viaturas; as outras entregam-se ao cliente e ficam no
            histórico.
          </p>
        </div>
        <WorkshopActions stand={stand} creatableTypes={activeTypes} candidates={candidates} />
      </div>

      <div className="mb-4 flex gap-1 rounded-xl bg-white/5 p-1 text-sm sm:w-fit">
        <Link href="/admin/oficina" className={`rounded-lg px-4 py-2 ${!history ? "bg-accent font-semibold text-ink" : "text-paper/70 hover:text-paper"}`}>
          Na oficina{!history ? ` (${vehicles.length})` : ""}
        </Link>
        <Link
          href="/admin/oficina?vista=historico"
          className={`rounded-lg px-4 py-2 ${history ? "bg-accent font-semibold text-ink" : "text-paper/70 hover:text-paper"}`}
        >
          Histórico
        </Link>
      </div>

      <FilterBar
        action="/admin/oficina"
        clearHref={base}
        active={filtered}
        fields={[
          ...(history ? [{ kind: "hidden" as const, name: "vista", value: "historico" }] : []),
          { kind: "text", name: "q", label: "Procurar", value: sp.q ?? "", placeholder: "Marca, modelo ou matrícula…" },
          {
            kind: "select",
            name: "motivo",
            label: "Motivo",
            value: motivo,
            options: [{ value: "", label: "Todos" }, ...WORKSHOP_PURPOSES.map((p) => ({ value: p, label: purposeLabel(p, stand) }))],
          },
          ...(allowedTypes.length > 1
            ? [
                {
                  kind: "select" as const,
                  name: "tipo",
                  label: "Carros / motas",
                  value: tipo,
                  options: [
                    { value: "", label: "Todos" },
                    { value: "car", label: "Carros" },
                    { value: "motorcycle", label: "Motas" },
                  ],
                },
              ]
            : []),
        ]}
      />

      {!history ? (
        <WorkshopList vehicles={shown} stand={stand} allowedTypes={allowedTypes} filtered={filtered} />
      ) : shownPast.length === 0 ? (
        <div className="card grid place-items-center p-16 text-center">
          <p className="text-4xl">📜</p>
          <p className="mt-3 font-medium text-paper">Sem histórico</p>
          <p className="mt-1 text-sm text-paper/50">
            {filtered ? "Sem resultados para estes filtros." : "As viaturas que saem da oficina aparecem aqui."}
          </p>
        </div>
      ) : (
        <ul className="card divide-y divide-white/5">
          {shownPast.map((v) => (
            <li key={v.visitId}>
              <Link href={`/admin/oficina/${v.carId}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-white/5">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-medium text-paper">
                    <span className="truncate">
                      {v.make} {v.model !== "—" ? v.model : ""}
                    </span>
                    {allowedTypes.length > 1 && <TypeTag type={v.vehicleType} />}
                  </span>
                  <span className="mt-0.5 block font-mono text-xs text-paper/60">{v.plate || "— sem matrícula —"}</span>
                </span>
                <PurposeBadge purpose={v.purpose} stand={stand} />
                <span className="text-xs text-paper/50">
                  {dia(v.enteredAt)} → {dia(v.leftAt)}
                </span>
                {v.status !== "workshop" && <StatusBadge status={v.status as CarStatus} />}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
