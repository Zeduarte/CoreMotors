import { requireSection } from "@/lib/guard";
import { getMaterials, getPartners, getStaffNames } from "@/lib/materials";
import { getPickableVehicles } from "@/lib/workshop";
import { MaterialForm, MaterialList } from "@/components/admin/MaterialManager";
import { FilterBar } from "@/components/admin/FilterBar";
import { PopupButton, PopupTile } from "@/components/admin/Popup";
import { formatPrice } from "@/lib/format";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ de?: string; ate?: string; pessoa?: string; parceiro?: string; para?: string; q?: string }>;

/**
 * Oficina → Material: o material comprado, sempre com o parceiro onde foi
 * buscado, para uma viatura ou para a oficina (stand, limpeza, ferramentas…).
 */
export default async function MaterialPage({ searchParams }: { searchParams: SearchParams }) {
  await requireSection("oficina");
  const sp = await searchParams;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(new Date());
  // Por defeito, do início do mês até hoje.
  const from = sp.de ?? `${today.slice(0, 7)}-01`;
  const to = sp.ate ?? "";

  const [{ entries, manageable, missingTable }, partners, vehicles, profiles] = await Promise.all([
    getMaterials({ from, to, person: sp.pessoa, partner: sp.parceiro, car: sp.para, q: sp.q }),
    getPartners(),
    getPickableVehicles(),
    getStaffNames(),
  ]);
  const names: Record<string, string> = Object.fromEntries(profiles.map((p) => [p.id, p.name]));
  const total = entries.reduce((n, e) => n + e.amount, 0);
  const forCars = entries.filter((e) => e.carId).reduce((n, e) => n + e.amount, 0);
  const filtered = !!(sp.de || sp.ate || sp.pessoa || sp.parceiro || sp.para || sp.q);
  // As viaturas que aparecem no material, para o filtro (mais as da oficina).
  const carOptions = new Map<string, string>();
  for (const v of vehicles.filter((v) => v.inWorkshop)) carOptions.set(v.id, v.label);
  for (const e of entries) if (e.carId) carOptions.set(e.carId, e.carLabel);
  if (sp.para && sp.para !== "oficina" && !carOptions.has(sp.para)) carOptions.set(sp.para, "Viatura escolhida");

  return (
    <>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-paper">Oficina · Material</h1>
          <p className="mt-1 text-sm text-paper/50">
            O material comprado, com o parceiro onde foi buscado. O de uma viatura entra também nos custos dela.
          </p>
        </div>
        <PopupButton label="＋ Registar material" title="Registar material" className="btn-primary">
          <MaterialForm vehicles={vehicles} partners={partners} />
        </PopupButton>
      </div>

      {missingTable && (
        <p role="alert" className="card mb-6 p-4 text-sm text-amber-300">
          Falta aplicar a migração <code>0063_oficina_material.sql</code> no Supabase.
        </p>
      )}

      <FilterBar
        action="/admin/oficina/material"
        active={filtered}
        fields={[
          { kind: "text", name: "q", label: "Material", value: sp.q ?? "", placeholder: "Procurar no material…" },
          { kind: "date", name: "de", label: "De", value: from },
          { kind: "date", name: "ate", label: "Até", value: to },
          {
            kind: "select",
            name: "para",
            label: "Viatura / oficina",
            value: sp.para ?? "",
            options: [
              { value: "", label: "Todos" },
              { value: "oficina", label: "Oficina" },
              ...[...carOptions].map(([value, label]) => ({ value, label })),
            ],
          },
          {
            kind: "select",
            name: "parceiro",
            label: "Parceiro",
            value: sp.parceiro ?? "",
            options: [{ value: "", label: "Todos" }, ...partners.map((p) => ({ value: p.id, label: p.name }))],
          },
          {
            kind: "select",
            name: "pessoa",
            label: "Pessoa",
            value: sp.pessoa ?? "",
            options: [{ value: "", label: "Todas" }, ...profiles.map((p) => ({ value: p.id, label: p.name }))],
          },
        ]}
      />

      <div className="mb-6 grid grid-cols-3 gap-3">
        <PopupTile label="Total" value={formatPrice(total)} hint={`${entries.length} ${entries.length === 1 ? "registo" : "registos"}`} />
        <PopupTile label="Viaturas" value={formatPrice(forCars)} />
        <PopupTile label="Oficina" value={formatPrice(total - forCars)} />
      </div>

      <MaterialList entries={entries} manageable={manageable} vehicles={vehicles} partners={partners} names={names} />
    </>
  );
}
