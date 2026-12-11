"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { markInspectionDone, markIucPaid } from "@/lib/actions/deadlines";
import {
  canMarkIucPaid,
  deadlineState,
  formatDay,
  suggestIuc,
  suggestNextInspection,
  todayLisbon,
  type Iuc2027Month,
} from "@/lib/vehicle-deadlines";

export interface DeadlineValues {
  next_inspection: string;
  iuc_due: string;
}

const STATE = {
  late: { text: "Em atraso", className: "text-red-300" },
  soon: { text: "A vencer em breve", className: "text-amber-300" },
};

function State({ day, today }: { day: string; today: string }) {
  const state = deadlineState(day, today);
  if (state !== "late" && state !== "soon") return null;
  return <p className={`mt-1 text-xs font-semibold ${STATE[state].className}`}>{STATE[state].text}</p>;
}

/**
 * Os prazos da viatura, na ficha. Ao indicar a inspeção, o IUC preenche-se
 * sozinho — a não ser que alguém já o tenha escrito à mão. «Pago» e «Feita»
 * gravam logo (só numa viatura que já existe e sem datas por guardar).
 */
export function VehicleDeadlines({
  carId,
  motorcycle,
  values,
  saved,
  month2027,
  onChange,
  onSaved,
}: {
  carId?: string;
  motorcycle: boolean;
  values: DeadlineValues;
  /** As datas gravadas: com outras por guardar, primeiro guarda-se a ficha. */
  saved: DeadlineValues;
  month2027: Iuc2027Month;
  onChange: (patch: Partial<DeadlineValues>) => void;
  /** Datas que as ações já gravaram. */
  onSaved: (patch: Partial<DeadlineValues> & { last_inspection?: string }) => void;
}) {
  const [pending, start] = useTransition();
  // O último valor posto por nós: só esse se pode substituir sem perguntar.
  const [auto, setAuto] = useState("");
  const [finishing, setFinishing] = useState(false);
  const today = todayLisbon();
  const [next, setNext] = useState(() => suggestNextInspection(today));
  const suggestion = suggestIuc(today, values.next_inspection, month2027);
  const unsaved = values.iuc_due !== saved.iuc_due || values.next_inspection !== saved.next_inspection;

  function changeInspection(day: string) {
    const patch: Partial<DeadlineValues> = { next_inspection: day };
    if (day && (!values.iuc_due || values.iuc_due === auto)) {
      patch.iuc_due = suggestIuc(today, day, month2027);
      setAuto(patch.iuc_due);
    }
    onChange(patch);
  }

  function pay() {
    if (!carId) return;
    if (!window.confirm(`Marcar como pago o IUC de ${formatDay(values.iuc_due)}? A data passa para o ano seguinte.`)) return;
    start(async () => {
      const res = await markIucPaid([carId]);
      if (!res.ok) return void toast.error(res.error ?? "Não foi possível guardar.");
      toast.success(res.message);
      onSaved({ iuc_due: res.iuc_due ?? "" });
    });
  }

  function finish() {
    if (!carId) return;
    start(async () => {
      const res = await markInspectionDone(carId, next);
      if (!res.ok) return void toast.error(res.error ?? "Não foi possível guardar.");
      toast.success(res.message);
      setFinishing(false);
      onSaved({ next_inspection: res.next_inspection ?? "", last_inspection: res.last_inspection });
    });
  }

  const small = "rounded-full border border-white/15 px-3 py-1.5 text-xs text-paper hover:border-accent disabled:opacity-50";
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div>
        <label className="field-label" htmlFor="next_inspection">Próxima inspeção</label>
        <input
          id="next_inspection"
          type="date"
          className="field"
          value={values.next_inspection}
          onChange={(e) => changeInspection(e.target.value)}
        />
        <State day={values.next_inspection} today={today} />
        {motorcycle && (
          <p className="mt-1 text-xs text-paper/40">As motas estão isentas de inspeção: deixe em branco, a não ser que precise.</p>
        )}
        {carId && saved.next_inspection && !unsaved && !finishing && (
          <button type="button" className={`mt-2 ${small}`} disabled={pending} onClick={() => setFinishing(true)}>
            Inspeção feita
          </button>
        )}
        {finishing && (
          <div className="mt-2 space-y-2 rounded-xl border border-white/10 p-3">
            <label className="block text-xs text-paper/70" htmlFor="following_inspection">
              Feita hoje. Data da próxima (em branco se não souber):
            </label>
            <input id="following_inspection" type="date" className="field" value={next} onChange={(e) => setNext(e.target.value)} />
            <div className="flex gap-2">
              <button type="button" className={small} disabled={pending} onClick={finish}>Guardar inspeção</button>
              <button type="button" className={small} disabled={pending} onClick={() => setFinishing(false)}>Cancelar</button>
            </div>
          </div>
        )}
      </div>
      <div>
        <label className="field-label" htmlFor="iuc_due">Data limite do IUC</label>
        <input
          id="iuc_due"
          type="date"
          className="field"
          value={values.iuc_due}
          onChange={(e) => onChange({ iuc_due: e.target.value })}
        />
        <State day={values.iuc_due} today={today} />
        {!values.iuc_due && (
          <button
            type="button"
            className={`mt-2 ${small}`}
            onClick={() => {
              setAuto(suggestion);
              onChange({ iuc_due: suggestion });
            }}
          >
            Usar {formatDay(suggestion)}
          </button>
        )}
        <p className="mt-1 text-xs text-paper/40">
          A partir de 2027 paga quem tem a viatura em seu nome a 1 de janeiro. Se a comprou depois, o deste ano é do dono anterior: ponha a data do próximo.
        </p>
        {carId && !unsaved && canMarkIucPaid(saved.iuc_due, today) && (
          <button type="button" className={`mt-2 ${small}`} disabled={pending} onClick={pay}>
            IUC pago
          </button>
        )}
      </div>
      {carId && unsaved && (
        <p className="text-xs text-amber-300 sm:col-span-2">Datas por guardar: guarde a ficha para as gravar.</p>
      )}
    </div>
  );
}
