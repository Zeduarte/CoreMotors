import { ActionForm, Field } from "./ActionForm";
import { PopupTile } from "./Popup";
import { VehicleRateForm } from "./VehicleRateForm";
import { ExpenseRow } from "./ExpenseRow";
import { addVehicleCost, saveFinancials } from "@/lib/actions/operations";
import { COST_LABELS, marginHint } from "@/lib/operations";
import { formatPrice } from "@/lib/format";
import type { VehicleFinance } from "@/lib/vehicle-finance";

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(new Date());
const day = (d: string | null) => (d ? d.split("-").reverse().join("/") : "");

/**
 * Custos de uma viatura em cartões simples. Cada cartão abre um popup onde se
 * regista ou corrige o valor (compra, despesas, mão de obra).
 */
export function FinanceTiles({
  carId,
  price,
  f,
  compact = false,
  seePurchase = false,
  seeMargin = false,
}: {
  carId: string;
  /** Preço anunciado (para a margem prevista). */
  price: number | null;
  f: VehicleFinance;
  /** Na ficha da viatura: só Compra, Despesas e Margem. */
  compact?: boolean;
  /** Permissão «Valor de aquisição»: ver e lançar a compra. */
  seePurchase?: boolean;
  /** Permissão «Margens». */
  seeMargin?: boolean;
}) {
  const margin = f.actual ?? f.expected;
  const tiles = 1 + Number(seePurchase) + Number(seeMargin) + Number(!compact);
  const lg = ["lg:grid-cols-1", "lg:grid-cols-2", "lg:grid-cols-3", "lg:grid-cols-4"][tiles - 1];
  const marginLabel = f.actual != null ? "Margem realizada" : "Margem prevista";

  return (
    <div className={`grid grid-cols-2 gap-3 ${lg}`}>
      {seePurchase && (
  <PopupTile
          icon="🧾"
          label="Compra"
          value={f.purchase == null ? "Por registar" : formatPrice(f.purchase)}
          tone={f.purchase == null ? "muted" : "default"}
          hint={f.acquiredOn ? `Comprada a ${day(f.acquiredOn)}` : "Toque para registar"}
          title="Compra da viatura"
          subtitle="Preço e data em que o stand comprou a viatura."
        >
          <ActionForm action={saveFinancials} className="space-y-4" closeOnSuccess success="Compra guardada.">
            <input type="hidden" name="car_id" value={carId} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Preço de compra (€)">
                <input className="field" type="number" step="0.01" min="0" name="purchase_price" defaultValue={f.purchase ?? ""} autoFocus />
              </Field>
              <Field label="Data de compra">
                <input className="field" type="date" name="acquired_on" defaultValue={f.acquiredOn ?? ""} max={today()} />
              </Field>
            </div>
          </ActionForm>
        </PopupTile>
      )}

      <PopupTile
        icon="💶"
        label="Despesas"
        value={formatPrice(f.total)}
        hint={
          f.expenses.length || f.labourCost
            ? `${f.expenses.length} ${f.expenses.length === 1 ? "despesa" : "despesas"}${f.labourCost ? ` + oficina` : ""}`
            : "Sem despesas · toque para juntar"
        }
        title="Despesas"
        subtitle={`Total ${formatPrice(f.total)} — toque numa despesa para a corrigir.`}
      >
        <ExpensesManager carId={carId} f={f} />
      </PopupTile>

      {!compact && (
        <PopupTile
          icon="🔧"
          label="Mão de obra"
          value={formatPrice(f.labourCost)}
          hint={`${f.workshopHours.toLocaleString("pt-PT")} h × ${formatPrice(f.rate)}/h`}
          title="Mão de obra da oficina"
          subtitle={`${f.workshopHours.toLocaleString("pt-PT")} h registadas na Oficina.`}
        >
          <VehicleRateForm carId={carId} defaultRate={f.defaultRate} override={f.overrideRate} bare />
        </PopupTile>
      )}

      {seeMargin && (
  <PopupTile
          icon="📈"
          label="Margem"
          value={margin == null ? "—" : formatPrice(margin)}
          tone={margin == null ? "muted" : margin >= 0 ? "good" : "bad"}
          hint={
            margin == null
              ? marginHint(f.purchase, price)
              : `${f.actual != null ? "Realizada" : "Prevista"}${f.days != null ? ` · ${f.days} dias` : ""}`
          }
          title={marginLabel}
        >
          <dl className="space-y-2 text-sm">
            <Row label={f.sale != null ? "Venda" : "Preço anunciado"} value={f.sale ?? price} />
            <Row label="Compra" value={f.purchase == null ? null : -f.purchase} />
            <Row label="Despesas" value={-f.manualCosts} />
            <Row label="Mão de obra" value={-f.labourCost} />
            <div className="flex justify-between border-t border-white/10 pt-2 font-semibold">
              <dt>Margem</dt>
              <dd className={margin == null ? "text-paper/40" : margin >= 0 ? "text-emerald-300" : "text-red-300"}>
                {margin == null ? "—" : formatPrice(margin)}
              </dd>
            </div>
          </dl>
          <p className="mt-4 text-xs text-paper/50">
            Margem = venda − compra − despesas − mão de obra. Não inclui impostos.
            {f.sale != null && f.soldOn && ` Vendida a ${day(f.soldOn)}.`}
            {f.days != null && ` ${f.days} dias em stock.`}
          </p>
        </PopupTile>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="flex justify-between">
      <dt className="text-paper/60">{label}</dt>
      <dd>{value == null ? "—" : formatPrice(value)}</dd>
    </div>
  );
}

/** Lista das despesas + juntar nova, dentro do popup. */
function ExpensesManager({ carId, f }: { carId: string; f: VehicleFinance }) {
  return (
    <div className="space-y-5">
      <ul className="divide-y divide-white/10 rounded-2xl border border-white/10">
        {f.labourCost > 0 && (
          <li className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <p className="truncate">Mão de obra (oficina)</p>
              <p className="text-xs text-paper/50">
                {f.workshopHours.toLocaleString("pt-PT")} h × {formatPrice(f.rate)}/h · automático
              </p>
            </div>
            <span className="shrink-0 font-medium">{formatPrice(f.labourCost)}</span>
          </li>
        )}
        {f.expenses.map((c) => (
          <ExpenseRow
            key={c.id}
            cost={{ id: c.id, description: c.description, category: c.category, amount: Number(c.amount), incurred_on: c.incurred_on }}
          />
        ))}
        {!f.expenses.length && f.labourCost === 0 && (
          <li className="px-4 py-6 text-center text-sm text-paper/50">Ainda sem despesas.</li>
        )}
      </ul>

      <ActionForm action={addVehicleCost} label="Juntar despesa" success="Despesa registada." className="space-y-3 rounded-2xl bg-white/5 p-4">
        <p className="text-sm font-semibold">Nova despesa</p>
        <input type="hidden" name="car_id" value={carId} />
        <Field label="Descrição">
          <input className="field" name="description" maxLength={500} required placeholder="Ex.: Pneus, transporte, inspeção…" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Valor (€)">
            <input className="field" name="amount" type="number" min="0.01" step="0.01" required inputMode="decimal" />
          </Field>
          <Field label="Data">
            <input className="field" name="incurred_on" type="date" defaultValue={today()} required />
          </Field>
        </div>
        <Field label="Tipo">
          <select name="category" className="field" defaultValue="parts">
            {Object.entries(COST_LABELS).map(([v, l]) => (
              <option value={v} key={v}>
                {l}
              </option>
            ))}
          </select>
        </Field>
      </ActionForm>
    </div>
  );
}
