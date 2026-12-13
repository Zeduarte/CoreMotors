"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { deleteMaterial, saveMaterial } from "@/lib/actions/materials";
import { Popup, usePopupClose } from "@/components/admin/Popup";
import { formatPrice } from "@/lib/format";
import type { MaterialEntry, Partner } from "@/lib/materials";
import type { PickableVehicle } from "@/lib/workshop";

function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const dia = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("pt-PT");

/**
 * Registar ou corrigir material: o parceiro onde foi buscado (escolhe-se um
 * que já existe ou escreve-se um novo) e a viatura, ou «Oficina» para o
 * material da oficina, do stand, produtos de limpeza…
 */
export function MaterialForm({
  vehicles,
  partners,
  initial,
  fixedCarId,
  onDone,
}: {
  vehicles: PickableVehicle[];
  partners: Partner[];
  initial?: MaterialEntry;
  /** Na página de uma viatura: o material é sempre dela. */
  fixedCarId?: string;
  onDone?: () => void;
}) {
  const router = useRouter();
  const closePopup = usePopupClose();
  const [pending, startTransition] = useTransition();
  const car = fixedCarId ?? (initial ? (initial.carId ?? "oficina") : "");
  // Se a viatura do registo já não está na lista (vendida, entregue), continua escolhível.
  const extra = initial?.carId && !vehicles.some((v) => v.id === initial.carId) ? [{ id: initial.carId, label: initial.carLabel, inWorkshop: false }] : [];
  const list = [...extra, ...vehicles];

  function submit(fd: FormData) {
    startTransition(async () => {
      const res = await saveMaterial(fd);
      if (res.ok) {
        toast.success(initial ? "Material corrigido." : "Material registado.");
        router.refresh();
        onDone?.();
        closePopup?.();
      } else toast.error(res.error ?? "Erro ao guardar.");
    });
  }

  return (
    <form action={submit} className="space-y-3">
      {initial && <input type="hidden" name="id" value={initial.id} />}
      {fixedCarId ? (
        <input type="hidden" name="car" value={fixedCarId} />
      ) : (
        <label className="block">
          <span className="field-label">Para</span>
          <select name="car" className="field" defaultValue={car} required>
            <option value="" disabled>
              Escolha…
            </option>
            <option value="oficina">🔧 Oficina (oficina, stand, limpeza…)</option>
            {list.some((v) => v.inWorkshop) && (
              <optgroup label="Na oficina">
                {list.filter((v) => v.inWorkshop).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </optgroup>
            )}
            {list.some((v) => !v.inWorkshop) && (
              <optgroup label="Outras viaturas">
                {list.filter((v) => !v.inWorkshop).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
      )}
      <label className="block">
        <span className="field-label">Parceiro (onde foi buscar)</span>
        <input
          name="partner"
          list="material-partners"
          defaultValue={initial?.partnerName ?? ""}
          placeholder="Escolha ou escreva um novo…"
          className="field"
          required
        />
        <datalist id="material-partners">
          {partners.map((p) => (
            <option key={p.id} value={p.name} />
          ))}
        </datalist>
      </label>
      <label className="block">
        <span className="field-label">Material</span>
        <input name="description" defaultValue={initial?.description ?? ""} placeholder="Ex.: Pastilhas de travão, óleo 10W40…" className="field" required />
      </label>
      <div className="grid grid-cols-3 gap-3">
        <label className="block">
          <span className="field-label">Quantidade</span>
          <input name="quantity" type="number" step="0.01" min="0.01" defaultValue={initial?.quantity ?? 1} className="field" />
        </label>
        <label className="block">
          <span className="field-label">Valor total (€)</span>
          <input name="amount" type="number" step="0.01" min="0.01" defaultValue={initial?.amount ?? ""} className="field" required />
        </label>
        <label className="block">
          <span className="field-label">Data</span>
          <input name="bought_on" type="date" defaultValue={initial?.boughtOn ?? todayISO()} className="field" required />
        </label>
      </div>
      <div className="flex justify-end gap-2 pt-1">
        <button type="submit" disabled={pending} className="btn-primary">
          {pending ? "A guardar…" : initial ? "Guardar" : "Registar"}
        </button>
      </div>
    </form>
  );
}

/** Lista de material com correção (popup) e apagar, para quem pode. */
export function MaterialList({
  entries,
  manageable,
  vehicles,
  partners,
  names,
  showCar = true,
}: {
  entries: MaterialEntry[];
  manageable: string[];
  vehicles: PickableVehicle[];
  partners: Partner[];
  /** Nome de cada pessoa, pelo id. */
  names: Record<string, string>;
  showCar?: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<MaterialEntry | null>(null);
  const [pending, startTransition] = useTransition();
  const can = new Set(manageable);

  function remove(e: MaterialEntry) {
    if (!confirm(`Apagar «${e.description}»?${e.carId ? " Sai também dos custos da viatura." : ""}`)) return;
    startTransition(async () => {
      const res = await deleteMaterial(e.id);
      if (res.ok) {
        toast.success("Material apagado.");
        router.refresh();
      } else toast.error(res.error ?? "Erro ao apagar.");
    });
  }

  if (!entries.length)
    return (
      <div className="card grid place-items-center p-12 text-center">
        <p className="text-3xl">📦</p>
        <p className="mt-2 text-sm text-paper/50">Sem material registado.</p>
      </div>
    );

  return (
    <>
      <ul className="card divide-y divide-white/5">
        {entries.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-paper">
                {e.description}
                {e.quantity !== 1 && <span className="text-paper/50"> × {e.quantity.toLocaleString("pt-PT")}</span>}
              </p>
              <p className="mt-0.5 text-xs text-paper/50">
                {dia(e.boughtOn)} · {e.partnerName}
                {showCar && (
                  <>
                    {" · "}
                    {e.carId ? (
                      <Link href={`/admin/oficina/${e.carId}`} className="text-accent hover:underline">
                        {e.carLabel}
                      </Link>
                    ) : (
                      "Oficina"
                    )}
                  </>
                )}
                {" · "}
                {e.createdBy ? (names[e.createdBy] ?? "—") : (e.createdByName ?? "Utilizador apagado")}
              </p>
            </div>
            <span className="font-semibold text-paper">{formatPrice(e.amount)}</span>
            {can.has(e.id) && (
              <span className="flex gap-1">
                <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setEditing(e)}>
                  Editar
                </button>
                <button type="button" disabled={pending} className="btn-ghost px-2 py-1 text-xs text-red-300" onClick={() => remove(e)}>
                  Apagar
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {editing && (
        <Popup title="Corrigir material" subtitle={editing.description} onClose={() => setEditing(null)}>
          <MaterialForm vehicles={vehicles} partners={partners} initial={editing} onDone={() => setEditing(null)} />
        </Popup>
      )}
    </>
  );
}
