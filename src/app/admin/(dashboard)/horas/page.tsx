import Link from "next/link";
import { requireSection } from "@/lib/guard";
import { getProfiles } from "@/lib/admin-queries";
import { getHours } from "@/lib/hours-queries";
import { monthRange, summarizeHours } from "@/lib/hours";
import { canAccess } from "@/lib/permissions";
import { HoursForm, HoursList } from "@/components/admin/HoursManager";
import { PopupButton, PopupTile } from "@/components/admin/Popup";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ mes?: string }>;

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
  const summary = summarizeHours(entries);
  const names: Record<string, string> = Object.fromEntries(
    profiles.map((p) => [p.id, p.full_name || p.email || "—"]),
  );

  const monthLabel = new Date(`${range.from}T12:00:00`).toLocaleDateString("pt-PT", {
    month: "long",
    year: "numeric",
  });
  const link = (mes: string) => `/admin/horas?mes=${mes}`;
  const canOpenWorkshop = canAccess(me.role, me.allowed_sections, "oficina");

  return (
    <>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-paper">Horas</h1>
          <p className="mt-1 text-sm text-paper/50">
            {isAdmin
              ? "Horas da equipa. Toque numa pessoa para ver as horas dela."
              : "As suas horas. As feitas nas viaturas aparecem sozinhas."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={link(range.prev)} className="btn-ghost px-3" aria-label="Mês anterior">‹</Link>
          <span className="min-w-36 text-center text-sm font-medium capitalize text-paper">{monthLabel}</span>
          <Link href={link(range.next)} className="btn-ghost px-3" aria-label="Mês seguinte">›</Link>
          <PopupButton label="＋ Registar horas" title="Registar horas" className="btn-primary">
            <HoursForm bare />
          </PopupButton>
        </div>
      </div>

      {missingTable && (
        <p role="alert" className="card mb-6 p-4 text-sm text-amber-300">
          Falta aplicar a migração <code>0029_time_entries.sql</code> no Supabase. Até lá só aparecem as horas das viaturas.
        </p>
      )}

      <div className="mb-8 grid grid-cols-3 gap-3">
        <PopupTile
          label="Total"
          value={h(summary.total)}
          hint={summary.open ? `● ${summary.open} em curso` : undefined}
        />
        <PopupTile label="Viaturas" value={h(summary.vehicle)} />
        <PopupTile label="Outras" value={h(summary.other)} />
      </div>

      {isAdmin ? (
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
                    hint={`Viaturas ${h(p.vehicle)} · Outras ${h(p.other)}`}
                    title={name}
                    subtitle={`${monthLabel.charAt(0).toUpperCase()}${monthLabel.slice(1)} · ${h(p.total)}`}
                    wide
                  >
                    <HoursList
                      entries={entries.filter((e) => e.personId === p.personId)}
                      canOpenWorkshop={canOpenWorkshop}
                      currentUserId={me.id}
                      isAdmin
                    />
                  </PopupTile>
                );
              })}
            </div>
          ) : (
            <div className="card grid place-items-center p-12 text-center">
              <p className="text-3xl">⏱️</p>
              <p className="mt-2 text-sm text-paper/50">Sem horas registadas neste mês.</p>
            </div>
          )}
        </section>
      ) : (
        <HoursList entries={entries} canOpenWorkshop={canOpenWorkshop} currentUserId={me.id} isAdmin={false} />
      )}
    </>
  );
}
