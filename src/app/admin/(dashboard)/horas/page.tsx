import Link from "next/link";
import { requireSection } from "@/lib/guard";
import { getProfiles } from "@/lib/admin-queries";
import { getHours } from "@/lib/hours-queries";
import { monthRange, summarizeHours } from "@/lib/hours";
import { canAccess } from "@/lib/permissions";
import { HoursForm, HoursList } from "@/components/admin/HoursManager";
import { PopupButton, PopupTile } from "@/components/admin/Popup";
import { FilterBar } from "@/components/admin/FilterBar";
import { canManageHoursOf, getPickableVehicles } from "@/lib/workshop";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ mes?: string; pessoa?: string; onde?: string; veiculo?: string; q?: string }>;

const h = (n: number) => `${n.toLocaleString("pt-PT")} h`;

/**
 * Horas de trabalho. Cada um vê as suas: as feitas nas viaturas (Oficina ou
 * WhatsApp) aparecem sozinhas, e aqui regista-se o resto (num popup). O
 * administrador vê um cartão por pessoa; tocar nele abre as horas dessa pessoa.
 */
export default async function HorasPage({ searchParams }: { searchParams: SearchParams }) {
  const me = await requireSection("horas");
  const params = await searchParams;
  const isAdmin = me.role === "admin";

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(new Date());
  const range = monthRange(params.mes, today);

  // O administrador vê as de toda a gente; os outros, sempre só as suas.
  const [{ entries, missingTable }, profiles] = await Promise.all([
    getHours(range.from, range.to, isAdmin ? null : me.id),
    isAdmin ? getProfiles() : Promise.resolve([]),
  ]);
  const canOpenWorkshop = canAccess(me.role, me.allowed_sections, "oficina");
  const vehicles = canOpenWorkshop ? await getPickableVehicles() : [];

  // Filtros: pessoa (administrador), oficina/viaturas, uma viatura, texto.
  const pessoa = isAdmin && params.pessoa ? params.pessoa : "";
  const onde = params.onde === "oficina" || params.onde === "viaturas" ? params.onde : "";
  const veiculo = params.veiculo ?? "";
  const q = (params.q ?? "").trim().toLowerCase();
  const shown = entries.filter(
    (e) =>
      (!pessoa || e.personId === pessoa) &&
      (!onde || (onde === "oficina" ? e.kind === "other" : e.kind === "vehicle")) &&
      (!veiculo || e.vehicle?.id === veiculo) &&
      (!q || `${e.description} ${e.vehicle?.label ?? ""}`.toLowerCase().includes(q)),
  );
  const filtered = !!(pessoa || onde || veiculo || q);
  const summary = summarizeHours(shown);
  const names: Record<string, string> = Object.fromEntries(
    profiles.map((p) => [p.id, p.full_name || p.email || "—"]),
  );

  // Que horas de viatura quem vê pode corrigir (as suas e as de quem está abaixo).
  const db = await createClient();
  const authors = [...new Set(shown.filter((e) => e.kind === "vehicle").map((e) => e.personId))];
  const can = new Map(await Promise.all(authors.map(async (a) => [a, await canManageHoursOf(db, me, a)] as const)));
  const manageableVehicle = shown.filter((e) => e.kind === "vehicle" && can.get(e.personId)).map((e) => e.id);

  // As viaturas com horas neste mês, para o filtro.
  const carOptions = new Map<string, string>();
  for (const e of entries) if (e.vehicle) carOptions.set(e.vehicle.id, e.vehicle.label);

  const monthLabel = new Date(`${range.from}T12:00:00`).toLocaleDateString("pt-PT", {
    month: "long",
    year: "numeric",
  });
  const keep = new URLSearchParams(
    Object.entries({ pessoa, onde, veiculo, q: params.q ?? "" }).filter(([, v]) => v) as [string, string][],
  ).toString();
  const link = (mes: string) => `/admin/horas?mes=${mes}${keep ? `&${keep}` : ""}`;

  return (
    <>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-paper">Oficina · Horas</h1>
          <p className="mt-1 text-sm text-paper/50">
            {isAdmin
              ? "Horas da equipa. Toque numa pessoa para ver as horas dela."
              : "As suas horas: numa viatura ou na oficina (arrumações, gestão…)."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={link(range.prev)} className="btn-ghost px-3" aria-label="Mês anterior">‹</Link>
          <span className="min-w-36 text-center text-sm font-medium capitalize text-paper">{monthLabel}</span>
          <Link href={link(range.next)} className="btn-ghost px-3" aria-label="Mês seguinte">›</Link>
          <PopupButton label="＋ Registar horas" title="Registar horas" className="btn-primary">
            <HoursForm bare vehicles={canOpenWorkshop ? vehicles : undefined} />
          </PopupButton>
        </div>
      </div>

      {missingTable && (
        <p role="alert" className="card mb-6 p-4 text-sm text-amber-300">
          Falta aplicar a migração <code>0029_time_entries.sql</code> no Supabase. Até lá só aparecem as horas das viaturas.
        </p>
      )}

      <FilterBar
        action="/admin/horas"
        clearHref={`/admin/horas?mes=${range.month}`}
        active={filtered}
        fields={[
          { kind: "hidden", name: "mes", value: range.month },
          { kind: "text", name: "q", label: "Procurar", value: params.q ?? "", placeholder: "Tarefa ou viatura…" },
          ...(isAdmin
            ? [
                {
                  kind: "select" as const,
                  name: "pessoa",
                  label: "Pessoa",
                  value: pessoa,
                  options: [{ value: "", label: "Todas" }, ...profiles.map((p) => ({ value: p.id, label: p.full_name || p.email || "—" }))],
                },
              ]
            : []),
          {
            kind: "select",
            name: "onde",
            label: "Onde",
            value: onde,
            options: [
              { value: "", label: "Tudo" },
              { value: "viaturas", label: "Viaturas" },
              { value: "oficina", label: "Oficina" },
            ],
          },
          {
            kind: "select",
            name: "veiculo",
            label: "Carro / mota",
            value: veiculo,
            options: [{ value: "", label: "Todos" }, ...[...carOptions].map(([value, label]) => ({ value, label }))],
          },
        ]}
      />

      <div className="mb-8 grid grid-cols-3 gap-3">
        <PopupTile
          label="Total"
          value={h(summary.total)}
          hint={summary.open ? `● ${summary.open} em curso` : undefined}
        />
        <PopupTile label="Viaturas" value={h(summary.vehicle)} />
        <PopupTile label="Oficina" value={h(summary.other)} />
      </div>

      {isAdmin && !pessoa ? (
        <section>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-paper/50">Equipa</h2>
          {summary.byPerson.length ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {summary.byPerson.map((p) => {
                const name = p.personId ? (names[p.personId] ?? "—") : "Utilizador apagado";
                const label = p.personId === me.id ? `${name} (você)` : name;
                return (
                  <PopupTile
                    key={p.personId ?? "sem"}
                    label={label}
                    value={h(p.total)}
                    hint={`Viaturas ${h(p.vehicle)} · Oficina ${h(p.other)}`}
                    title={name}
                    subtitle={`${monthLabel.charAt(0).toUpperCase()}${monthLabel.slice(1)} · ${h(p.total)}`}
                    wide
                  >
                    <HoursList
                      entries={shown.filter((e) => e.personId === p.personId)}
                      canOpenWorkshop={canOpenWorkshop}
                      currentUserId={me.id}
                      isAdmin
                      manageableVehicle={manageableVehicle}
                      vehicles={vehicles}
                    />
                  </PopupTile>
                );
              })}
            </div>
          ) : (
            <div className="card grid place-items-center p-12 text-center">
              <p className="text-3xl">⏱️</p>
              <p className="mt-2 text-sm text-paper/50">{filtered ? "Sem horas para estes filtros." : "Sem horas registadas neste mês."}</p>
            </div>
          )}
        </section>
      ) : (
        <HoursList
          entries={shown}
          canOpenWorkshop={canOpenWorkshop}
          currentUserId={me.id}
          isAdmin={isAdmin}
          manageableVehicle={manageableVehicle}
          vehicles={vehicles}
        />
      )}
    </>
  );
}
