"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { deleteVehicleCost } from "@/lib/actions/operations";

/** ✕ ao lado de uma despesa: confirma, apaga e atualiza a lista. */
export function DeleteCostButton({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      aria-label={`Apagar ${label}`}
      className="rounded-lg px-2 py-1 text-paper/40 transition-colors hover:bg-red-500/10 hover:text-red-300 disabled:opacity-50"
      onClick={() => {
        if (!confirm(`Apagar «${label}»? A alteração fica no histórico.`)) return;
        start(async () => {
          const fd = new FormData();
          fd.set("id", id);
          const r = await deleteVehicleCost(fd);
          if (r.ok) {
            toast.success("Despesa apagada.");
            router.refresh();
          } else toast.error(r.error ?? "Não foi possível apagar.");
        });
      }}
    >
      ✕
    </button>
  );
}
