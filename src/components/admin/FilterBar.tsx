"use client";

import Link from "next/link";

export type FilterField =
  | { kind: "select"; name: string; label: string; value: string; options: { value: string; label: string }[] }
  | { kind: "text"; name: string; label: string; value: string; placeholder?: string }
  | { kind: "date"; name: string; label: string; value: string }
  | { kind: "hidden"; name: string; value: string };

/**
 * Filtros de uma lista, no endereço da página (?pessoa=…&veiculo=…): dá para
 * guardar ou partilhar a vista. As listas filtram logo ao escolher; o texto
 * filtra ao carregar Enter ou «Filtrar».
 */
export function FilterBar({
  fields,
  action,
  active,
  clearHref,
}: {
  fields: FilterField[];
  action: string;
  active?: boolean;
  /** Para onde vai «Limpar» (por defeito, a página sem filtros). */
  clearHref?: string;
}) {
  const visible = fields.filter((f) => f.kind !== "hidden");
  return (
    <form
      method="get"
      action={action}
      className="card mb-6 grid gap-3 p-3 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end"
      onChange={(e) => {
        const t = e.target as HTMLElement;
        if (t.tagName === "SELECT" || (t as HTMLInputElement).type === "date") e.currentTarget.requestSubmit();
      }}
    >
      {fields.map((f) =>
        f.kind === "hidden" ? (
          <input key={f.name} type="hidden" name={f.name} value={f.value} />
        ) : (
          <label key={f.name} className={f.kind === "text" ? "block lg:min-w-56 lg:flex-1" : "block lg:min-w-40"}>
            <span className="field-label">{f.label}</span>
            {f.kind === "select" ? (
              <select name={f.name} defaultValue={f.value} className="field">
                {f.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                name={f.name}
                type={f.kind === "date" ? "date" : "search"}
                defaultValue={f.value}
                placeholder={f.kind === "text" ? f.placeholder : undefined}
                className="field"
              />
            )}
          </label>
        ),
      )}
      {visible.length > 0 && (
        <div className="flex gap-2 sm:col-span-2 lg:col-span-1">
          <button type="submit" className="btn-primary">
            Filtrar
          </button>
          {active && (
            <Link href={clearHref ?? action} className="btn-ghost">
              Limpar
            </Link>
          )}
        </div>
      )}
    </form>
  );
}
