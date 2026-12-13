import { PreparationPanel } from "@/components/admin/PreparationPanel";
import { notFound } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { requireSection } from "@/lib/guard";
import { getWorkshopVehicle, getWorkshopCosts } from "@/lib/workshop";
import { TaskManager } from "@/components/admin/TaskManager";
import { WorkshopCostsPanel } from "@/components/admin/WorkshopCostsPanel";
import { WorkshopDeliver, WorkshopStage } from "@/components/admin/WorkshopStage";
import { MediaManager } from "@/components/admin/MediaManager";
import { MaterialForm, MaterialList } from "@/components/admin/MaterialManager";
import { PurposeBadge } from "@/components/admin/PurposeBadge";
import { getMaterials, getPartners, getStaffNames } from "@/lib/materials";
import { getPickableVehicles } from "@/lib/workshop";
import { getBranding } from "@/lib/queries";
import { purposeLabel } from "@/lib/workshop-purpose";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { PopupTile } from "@/components/admin/Popup";
import { createClient } from "@/lib/supabase/server";
import { preparationLabel } from "@/lib/operations";
import { formatPrice } from "@/lib/format";
import type { CarStatus } from "@/lib/supabase/database.types";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

export default async function OficinaVehiclePage({ params }: { params: Params }) {
  await requireSection("oficina");
  const { id } = await params;
  const vehicle = await getWorkshopVehicle(id);
  if (!vehicle) notFound();
  const db = await createClient();
  const [costs, { data: prep }, materials, partners, vehicles, staff, branding] = await Promise.all([
    getWorkshopCosts(id),
    db.from("preparation_tasks").select("stage,status").eq("car_id", id),
    getMaterials({ car: id }),
    getPartners(),
    getPickableVehicles(),
    getStaffNames(),
    getBranding(),
  ]);
  const stand = branding.companyName;
  const names: Record<string, string> = Object.fromEntries(staff.map((p) => [p.id, p.name]));
  // Custos lançados antes do Material (sem parceiro): só se veem.
  const oldCosts = materials.missingTable ? costs : costs.filter((c) => !c.material_id);
  const dia = (iso: string) => new Date(iso).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon" });

  const hours = vehicle.logs.reduce((n, t) => n + Number(t.hours || 0), 0);
  const running = vehicle.logs.some((t) => !t.end_time);
  const material =
    materials.entries.reduce((n, m) => n + m.amount, 0) + oldCosts.reduce((n, c) => n + Number(c.amount), 0);
  const materialCount = materials.entries.length + oldCosts.length;
  const prepTasks = prep ?? [];
  const prepDone = prepTasks.filter((t) => t.status === "done").length;
  const name = `${vehicle.make} ${vehicle.model !== "—" ? vehicle.model : ""}${vehicle.variant ? ` ${vehicle.variant}` : ""}`;

  return (
    <>
      <Link href="/admin/oficina" className="mb-5 inline-flex items-center gap-2 text-sm text-paper/60 hover:text-paper">
        <span aria-hidden>←</span> Oficina
      </Link>

      <div className="mb-6 flex flex-wrap items-center gap-4">
        {vehicle.photos[0] && (
          <div className="relative h-16 w-24 shrink-0 overflow-hidden rounded-xl bg-ink-muted">
            <Image src={vehicle.photos[0].src} alt={vehicle.photos[0].alt} fill sizes="96px" className="object-cover" />
          </div>
        )}
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-bold text-paper">{name}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-mono text-accent">{vehicle.plate || "— sem matrícula —"}</span>
            {vehicle.year && <span className="text-paper/50">· {vehicle.year}</span>}
            {vehicle.status !== "workshop" && <StatusBadge status={vehicle.status as CarStatus} />}
            {vehicle.purpose && <PurposeBadge purpose={vehicle.purpose} stand={stand} />}
          </p>
        </div>
        <div className="sm:ml-auto">
          {vehicle.purpose === "sale" || (!vehicle.purpose && vehicle.status !== "workshop" && vehicle.status !== "sold") ? (
            <WorkshopStage carId={vehicle.id} status={vehicle.status as CarStatus} preparedTo="/admin/oficina" />
          ) : vehicle.purpose ? (
            <WorkshopDeliver carId={vehicle.id} doneTo="/admin/oficina" />
          ) : null}
        </div>
      </div>
      {vehicle.status === "prepared" && !vehicle.purpose && (
        <p className="-mt-3 mb-6 text-sm text-paper/50">Preparada: já aparece em Viaturas para ser completada e publicada.</p>
      )}
      {!vehicle.purpose && vehicle.visits.length > 0 && (vehicle.status === "workshop" || vehicle.status === "sold") && (
        <p className="-mt-3 mb-6 text-sm text-paper/50">
          Entregue ao cliente: está no histórico da oficina. Para voltar a entrar, use «Viatura que já existe» em Oficina.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <PopupTile
          icon="⏱️"
          label="Horas"
          value={`${hours.toLocaleString("pt-PT")} h`}
          tone={hours ? "default" : "muted"}
          hint={running ? "● Trabalho em curso" : `${vehicle.logs.length} ${vehicle.logs.length === 1 ? "registo" : "registos"} · toque para registar`}
          title="Horas de trabalho"
          subtitle={name}
          wide
        >
          <TaskManager carId={vehicle.id} initial={vehicle.logs} lastEnd={vehicle.lastEnd} manageable={vehicle.manageable} />
        </PopupTile>

        <PopupTile
          icon="🔩"
          label="Peças e material"
          value={formatPrice(material)}
          tone={material ? "default" : "muted"}
          hint={`${materialCount} ${materialCount === 1 ? "registo" : "registos"} · toque para juntar`}
          title="Peças e material"
          subtitle={name}
          wide
        >
          {materials.missingTable ? (
            <WorkshopCostsPanel carId={vehicle.id} initial={costs} bare />
          ) : (
            <div className="space-y-5">
              <MaterialForm vehicles={vehicles} partners={partners} fixedCarId={vehicle.id} />
              <MaterialList
                entries={materials.entries}
                manageable={materials.manageable}
                vehicles={vehicles}
                partners={partners}
                names={names}
                showCar={false}
              />
              {oldCosts.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-paper/50">Lançado antes (sem parceiro)</p>
                  <ul className="space-y-1 text-sm text-paper/70">
                    {oldCosts.map((c) => (
                      <li key={c.id} className="flex justify-between gap-3">
                        <span className="truncate">{c.description}</span>
                        <span>{formatPrice(Number(c.amount))}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </PopupTile>

        <PopupTile
          icon="✅"
          label="Preparação"
          value={prepTasks.length ? `${prepDone}/${prepTasks.length}` : "—"}
          tone={prepTasks.length ? "default" : "muted"}
          hint={preparationLabel(prepTasks)}
          title="Preparação e entrega"
          subtitle={name}
          wide
        >
          <PreparationPanel carId={vehicle.id} />
        </PopupTile>
      </div>

      <section className="mt-8">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-paper/50">Fotografias</h2>
        {vehicle.status === "workshop" ? (
          <MediaManager carId={vehicle.id} initial={vehicle.media} />
        ) : vehicle.photos.length ? (
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-2">
            {vehicle.photos.map((p, i) => (
              <div key={i} className="relative aspect-[4/3] w-28 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-ink-muted">
                <Image src={p.src} alt={p.alt} fill sizes="112px" className="object-cover" />
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-paper/50">Sem fotografias.</p>
        )}
        {vehicle.status !== "workshop" && (
          <p className="mt-2 text-xs text-paper/40">As fotografias juntam-se na oficina enquanto a viatura está «Na oficina».</p>
        )}
      </section>

      {vehicle.visits.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-paper/50">Passagens pela oficina</h2>
          <ul className="card divide-y divide-white/5 text-sm">
            {vehicle.visits.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                <span className="text-paper">{purposeLabel(v.purpose, stand)}</span>
                <span className="text-paper/50">
                  {dia(v.enteredAt)} → {v.leftAt ? dia(v.leftAt) : "na oficina"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
