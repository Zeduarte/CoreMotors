"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { editVehicleCost } from "@/lib/actions/operations";
import { COST_LABELS } from "@/lib/operations";
import { formatPrice } from "@/lib/format";
import { DeleteCostButton } from "./DeleteCostButton";

export interface ExpenseItem {
  id: string;
  description: string;
  category: string;
  amount: number;
  incurred_on: string;
}

const day = (d: string) => d.split("-").reverse().join("/");

/**
 * Uma despesa da lista: toque para a corrigir ali mesmo (descrição, valor,
 * data, tipo). O ✕ apaga.
 */
export function ExpenseRow({ cost }: { cost: ExpenseItem }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    fd.set("id", cost.id);
    start(async () => {
      setError("");
      const r = await editVehicleCost(fd);
      if (!r.ok) return setError(r.error ?? "Não foi possível guardar.");
      toast.success("Despesa corrigida.");
      setEditing(false);
      router.refresh();
    });
  }

  if (!editing)
    return (
      <li className="flex items-center justify-between gap-3 px-4 py-3">
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="group min-w-0 flex-1 text-left"
          title="Editar despesa"
        >
          <p className="truncate group-hover:text-accent">
            {cost.description} <span aria-hidden className="text-xs text-paper/30 group-hover:text-accent">✎</span>
          </p>
          <p className="text-xs text-paper/50">
            {COST_LABELS[cost.category] ?? cost.category} · {day(cost.incurred_on)}
          </p>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-medium">{formatPrice(Number(cost.amount))}</span>
          <DeleteCostButton id={cost.id} label={cost.description} />
        </div>
      </li>
    );

  return (
    <li className="bg-white/5 px-4 py-4">
      <form onSubmit={submit} className="space-y-3">
        <fieldset disabled={pending} className="space-y-3">
          <label className="block text-sm">
            <span className="mb-1 block text-paper/70">Descrição</span>
            <input className="field" name="description" defaultValue={cost.description} maxLength={500} required autoFocus />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm">
              <span className="mb-1 block text-paper/70">Valor (€)</span>
              <input className="field" name="amount" type="number" min="0.01" step="0.01" inputMode="decimal" defaultValue={cost.amount} required />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-paper/70">Data</span>
              <input className="field" name="incurred_on" type="date" defaultValue={cost.incurred_on} required />
            </label>
          </div>
          <label className="block text-sm">
            <span className="mb-1 block text-paper/70">Tipo</span>
            <select name="category" className="field" defaultValue={cost.category}>
              {Object.entries(COST_LABELS).map(([v, l]) => (
                <option value={v} key={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        {error && (
          <p role="alert" className="text-sm text-red-300">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={() => setEditing(false)} disabled={pending}>
            Cancelar
          </button>
          <button type="submit" className="btn-primary" disabled={pending}>
            {pending ? "A guardar…" : "Guardar"}
          </button>
        </div>
      </form>
    </li>
  );
}
