import { PURPOSE_STYLE, purposeLabel, type WorkshopPurpose } from "@/lib/workshop-purpose";

/** Etiqueta do motivo da entrada na oficina (venda, garantia, reparação externa). */
export function PurposeBadge({ purpose, stand }: { purpose: WorkshopPurpose; stand: string }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium backdrop-blur ${PURPOSE_STYLE[purpose]}`}>
      {purposeLabel(purpose, stand)}
    </span>
  );
}
