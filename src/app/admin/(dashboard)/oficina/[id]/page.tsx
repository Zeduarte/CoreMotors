import { PreparationPanel } from "@/components/admin/PreparationPanel";
import { notFound } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { requireSection } from "@/lib/guard";
import { getWorkshopVehicle, getWorkshopCosts } from "@/lib/workshop";
import { TaskManager } from "@/components/admin/TaskManager";
import { WorkshopCostsPanel } from "@/components/admin/WorkshopCostsPanel";
import { WorkshopStage } from "@/components/admin/WorkshopStage";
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
  const [costs, { data: prep }] = await Promise.all([
    getWorkshopCosts(id),
    db.from("preparation_tasks").select("stage,status").eq("car_id", id),
  ]);

  const hours = vehicle.logs.reduce((n, t) => n + Number(t.hours || 0), 0);
  const running = vehicle.logs.some((t) => !t.end_time);
  const material = costs.reduce((n, c) => n + Number(c.amount), 0);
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
            <StatusBadge status={vehicle.status as CarStatus} />
          </p>
        </div>
        <div className="sm:ml-auto">
          <WorkshopStage carId={vehicle.id} status={vehicle.status as CarStatus} preparedTo="/admin/oficina" />
        </div>
      </div>
      {vehicle.status === "prepared" && (
        <p className="-mt-3 mb-6 text-sm text-paper/50">Preparada: já aparece em Viaturas para ser completada e publicada.</p>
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
          hint={`${costs.length} ${costs.length === 1 ? "registo" : "registos"} · toque para juntar`}
          title="Peças e material"
          subtitle={name}
        >
          <WorkshopCostsPanel carId={vehicle.id} initial={costs} bare />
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

      {vehicle.photos.length > 1 && (
        <div className="-mx-1 mt-6 flex gap-2 overflow-x-auto px-1 pb-2">
          {vehicle.photos.slice(1).map((p, i) => (
            <div key={i} className="relative aspect-[4/3] w-28 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-ink-muted">
              <Image src={p.src} alt={p.alt} fill sizes="112px" className="object-cover" />
            </div>
          ))}
        </div>
      )}
    </>
  );
}
