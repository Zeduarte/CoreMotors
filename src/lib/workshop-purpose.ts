/**
 * Porque é que uma viatura está na oficina (`workshop_visits.purpose`, 0063).
 * Funções puras, para o servidor e para a interface.
 */

export const WORKSHOP_PURPOSES = ["sale", "warranty", "external"] as const;
export type WorkshopPurpose = (typeof WORKSHOP_PURPOSES)[number];

export function isWorkshopPurpose(v: unknown): v is WorkshopPurpose {
  return typeof v === "string" && (WORKSHOP_PURPOSES as readonly string[]).includes(v);
}

/** O nome a mostrar; a venda leva sempre o nome do stand. */
export function purposeLabel(p: WorkshopPurpose, stand: string): string {
  if (p === "sale") return `Venda no ${stand.trim() || "stand"}`;
  if (p === "warranty") return "Garantia";
  return "Reparação externa";
}

export const PURPOSE_HINT: Record<WorkshopPurpose, string> = {
  sale: "Para vender no stand: quando estiver pronta, dá-se como preparada e passa para Viaturas.",
  warranty: "Normalmente uma viatura já vendida. Quando estiver pronta, entrega-se ao cliente e fica no histórico.",
  external: "A viatura é de um cliente e só existe na oficina. Quando estiver pronta, entrega-se e fica no histórico.",
};

export const PURPOSE_STYLE: Record<WorkshopPurpose, string> = {
  sale: "bg-emerald-500/15 text-emerald-300",
  warranty: "bg-amber-500/15 text-amber-300",
  external: "bg-violet-500/15 text-violet-300",
};
