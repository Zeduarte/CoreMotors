"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createWorkshopVehicle, moveToWorkshop } from "@/lib/actions/workshop";
import type { VehicleType } from "@/lib/vehicle-categories";
import { TypeTag } from "./TypeFilter";
import type { WorkshopCandidate, WorkshopVehicle } from "@/lib/workshop";
import type { CarStatus } from "@/lib/supabase/database.types";
import { StatusBadge } from "./StatusBadge";
import { Popup } from "./Popup";
import { PurposeBadge } from "./PurposeBadge";
import { PURPOSE_HINT, WORKSHOP_PURPOSES, purposeLabel, type WorkshopPurpose } from "@/lib/workshop-purpose";

function PurposeChoice({ stand, value, onChange, only }: { stand: string; value: WorkshopPurpose; onChange: (p: WorkshopPurpose) => void; only?: WorkshopPurpose[] }) {
  const options = only ?? [...WORKSHOP_PURPOSES];
  return (
    <fieldset>
      <legend className="field-label">Porque entra na oficina</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {options.map((p) => (
          <label
            key={p}
            className={`cursor-pointer rounded-lg border px-3 py-2 text-sm ${value === p ? "border-accent bg-accent/10 text-paper" : "border-white/10 text-paper/70 hover:border-white/30"}`}
          >
            <input type="radio" name="purpose" value={p} checked={value === p} onChange={() => onChange(p)} className="sr-only" />
            {purposeLabel(p, stand)}
          </label>
        ))}
      </div>
      <p className="mt-2 text-xs text-paper/50">{PURPOSE_HINT[value]}</p>
    </fieldset>
  );
}

/** «Nova viatura» e «Pôr na oficina» (uma que já existe), no topo da página. */
export function WorkshopActions({
  stand,
  creatableTypes,
  candidates,
}: {
  stand: string;
  /** Os tipos que pode criar (os que o site vende): com dois, pergunta qual. */
  creatableTypes: VehicleType[];
  /** Viaturas que podem entrar: vendidas (garantia), rascunhos, preparadas, entregues. */
  candidates: WorkshopCandidate[];
}) {
  const router = useRouter();
  const askType = creatableTypes.length > 1;
  const [open, setOpen] = useState<"new" | "move" | null>(null);
  const [purpose, setPurpose] = useState<WorkshopPurpose>("sale");
  const [carId, setCarId] = useState("");
  const [pending, startTransition] = useTransition();
  const chosen = candidates.find((c) => c.id === carId);
  // Uma vendida volta em garantia ou reparação externa, nunca «para venda».
  const moveOptions: WorkshopPurpose[] = chosen?.status === "sold" ? ["warranty", "external"] : [...WORKSHOP_PURPOSES];

  function submitNew(formData: FormData) {
    startTransition(async () => {
      const res = await createWorkshopVehicle(formData);
      if (res.ok && res.id) {
        toast.success("Viatura na oficina.");
        router.push(`/admin/oficina/${res.id}`);
      } else {
        toast.error(res.error ?? "Erro ao criar viatura.");
      }
    });
  }

  function submitMove() {
    if (!carId) return toast.error("Escolha a viatura.");
    const p = moveOptions.includes(purpose) ? purpose : moveOptions[0]!;
    startTransition(async () => {
      const res = await moveToWorkshop(carId, p);
      if (res.ok) {
        toast.success("Viatura na oficina.");
        router.push(`/admin/oficina/${carId}`);
      } else {
        toast.error(res.error ?? "Não foi possível.");
      }
    });
  }

  const openWith = (k: "new" | "move", p: WorkshopPurpose) => (setPurpose(p), setOpen(k));

  return (
    <div className="flex flex-wrap gap-2">
      {candidates.length > 0 && (
        <button type="button" className="btn-ghost whitespace-nowrap" onClick={() => openWith("move", "warranty")}>
          ↩ Viatura que já existe
        </button>
      )}
      {creatableTypes.length > 0 && (
        <button type="button" onClick={() => openWith("new", "sale")} className="btn-primary whitespace-nowrap">
          ＋ Nova viatura
        </button>
      )}

      {open === "new" && (
        <Popup title="Nova viatura na oficina" subtitle="Basta o nome e a matrícula; o resto completa-se depois." onClose={() => setOpen(null)}>
          <form action={submitNew} className="space-y-3">
            <PurposeChoice stand={stand} value={purpose} onChange={setPurpose} />
            {!askType && <input type="hidden" name="vehicle_type" value={creatableTypes[0] ?? "car"} />}
            {askType && (
              <label className="block">
                <span className="field-label">Tipo</span>
                <select name="vehicle_type" className="field" defaultValue="motorcycle">
                  <option value="car">Carro</option>
                  <option value="motorcycle">Mota</option>
                </select>
              </label>
            )}
            <label className="block">
              <span className="field-label">Viatura (nome)</span>
              <input name="name" autoFocus placeholder={creatableTypes[0] === "motorcycle" || askType ? "Ex.: Yamaha R6" : "Ex.: BMW 320d"} className="field" required />
            </label>
            <label className="block">
              <span className="field-label">Matrícula</span>
              <input name="plate" placeholder="Ex.: 00-AA-00" className="field" required />
            </label>
            {purpose !== "sale" && (
              <p className="text-xs text-paper/50">
                Não aparece em Viaturas nem no site: fica só na oficina e, depois de entregue, no histórico.
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-ghost" onClick={() => setOpen(null)}>
                Cancelar
              </button>
              <button type="submit" disabled={pending} className="btn-primary">
                {pending ? "A criar…" : "Criar"}
              </button>
            </div>
          </form>
        </Popup>
      )}

      {open === "move" && (
        <Popup
          title="Viatura que já existe"
          subtitle="Uma vendida que volta em garantia, uma reparação que regressa ou uma do stand que precisa de mais trabalho."
          onClose={() => setOpen(null)}
        >
          <div className="space-y-3">
            <label className="block">
              <span className="field-label">Viatura</span>
              <input
                list="workshop-candidates"
                className="field"
                placeholder="Escreva a marca, o modelo ou a matrícula…"
                autoFocus
                onChange={(e) => {
                  const c = candidates.find((x) => x.label === e.target.value);
                  setCarId(c?.id ?? "");
                  if (c?.status === "sold" && purpose === "sale") setPurpose("warranty");
                }}
              />
              <datalist id="workshop-candidates">
                {candidates.map((c) => (
                  <option key={c.id} value={c.label}>
                    {c.status === "sold" ? "Vendida" : c.status === "workshop" ? "Entregue" : c.status === "prepared" ? "Preparada" : "Rascunho"}
                  </option>
                ))}
              </datalist>
            </label>
            {chosen && (
              <p className="text-xs text-paper/50">
                <StatusBadge status={chosen.status as CarStatus} />{" "}
                {chosen.status === "sold" && "Continua «Vendida» enquanto está na oficina."}
              </p>
            )}
            <PurposeChoice stand={stand} value={moveOptions.includes(purpose) ? purpose : moveOptions[0]!} onChange={setPurpose} only={moveOptions} />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="btn-ghost" onClick={() => setOpen(null)}>
                Cancelar
              </button>
              <button type="button" disabled={pending || !carId} onClick={submitMove} className="btn-primary">
                {pending ? "A guardar…" : "Pôr na oficina"}
              </button>
            </div>
          </div>
        </Popup>
      )}
    </div>
  );
}

export function WorkshopList({
  vehicles,
  stand,
  allowedTypes = ["car"],
  filtered = false,
}: {
  vehicles: WorkshopVehicle[];
  stand: string;
  /** Os tipos que o utilizador vê (etiqueta Carro/Mota nos cartões). */
  allowedTypes?: VehicleType[];
  /** Há filtros escolhidos (muda a mensagem da lista vazia). */
  filtered?: boolean;
}) {
  const mixed = allowedTypes.length > 1;

  if (vehicles.length === 0)
    return (
      <div className="card grid place-items-center p-16 text-center">
        <p className="text-4xl">🔧</p>
        <p className="mt-3 font-medium text-paper">Nenhuma viatura</p>
        <p className="mt-1 text-sm text-paper/50">
          {filtered ? "Sem resultados para estes filtros." : "Adicione uma viatura para começar."}
        </p>
      </div>
    );

  return (
    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {vehicles.map((v) => (
        <li key={v.id} className="min-w-0">
          <Link
            href={`/admin/oficina/${v.id}`}
            className="card group block overflow-hidden transition-colors hover:border-accent/50"
          >
            <div className="relative aspect-[16/10] bg-ink-muted">
              <Image src={v.cover.src} alt={v.cover.alt} fill sizes="(max-width:768px) 100vw, 33vw" className="object-cover" />
              {v.totalHours > 0 && (
                <span className="absolute right-2 top-2 rounded-full bg-accent px-2 py-0.5 text-[11px] font-bold text-ink">
                  {v.totalHours.toLocaleString("pt-PT")} h
                </span>
              )}
              <span className="absolute left-2 top-2 rounded-full bg-ink/80">
                <PurposeBadge purpose={v.purpose} stand={stand} />
              </span>
            </div>
            <div className="p-4">
              <p className="flex items-center gap-2 font-semibold text-paper group-hover:text-accent">
                <span className="truncate">
                  {v.make} {v.model !== "—" ? v.model : ""}
                </span>
                {mixed && <TypeTag type={v.vehicleType} />}
              </p>
              <p className="mt-1 font-mono text-sm text-paper/70">{v.plate || "— sem matrícula —"}</p>
              <div className="mt-2 flex items-center justify-between gap-2">
                <p className="text-xs text-paper/40">
                  {v.logCount} {v.logCount === 1 ? "registo" : "registos"}
                </p>
                <StatusBadge status={v.status as CarStatus} />
              </div>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
