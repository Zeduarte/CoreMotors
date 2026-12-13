"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createTimeEntry, deleteTimeEntry, updateTimeEntry } from "@/lib/actions/hours";
import { createWorklog, deleteWorklog, updateWorklog } from "@/lib/actions/workshop";
import type { PickableVehicle } from "@/lib/workshop";
import { usePopupClose } from "@/components/admin/Popup";
import type { HoursEntry } from "@/lib/hours";

function nowHM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const h = (n: number) => `${n.toLocaleString("pt-PT")} h`;

/**
 * Formulário para registar uma tarefa que não é numa viatura. Dentro de um
 * popup (`bare`) não tem cartão nem título, e fecha-o depois de registar.
 */
export function HoursForm({ bare = false, vehicles }: { bare?: boolean; vehicles?: PickableVehicle[] }) {
  const router = useRouter();
  const closePopup = usePopupClose();
  const [pending, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);

  const [where, setWhere] = useState("oficina");
  const onVehicle = where !== "oficina";

  function add(formData: FormData) {
    startTransition(async () => {
      // Numa viatura vai para as horas da viatura (Oficina); senão, horas da oficina.
      if (onVehicle) formData.set("car_id", where);
      const res = onVehicle ? await createWorklog(formData) : await createTimeEntry(formData);
      if (res.ok) {
        toast.success("Horas registadas.");
        formRef.current?.reset();
        setWhere("oficina");
        router.refresh();
        closePopup?.();
      } else {
        toast.error(res.error ?? "Erro ao registar.");
      }
    });
  }

  return (
    <form ref={formRef} action={add} className={bare ? "space-y-3" : "card space-y-3 p-4"}>
      {!bare && (
        <h2 className="text-sm font-semibold uppercase tracking-wider text-paper/50">
          Registar horas
        </h2>
      )}
      {vehicles ? (
        <VehiclePicker value={where} onChange={setWhere} vehicles={vehicles} />
      ) : (
        <p className="text-xs text-paper/50">
          Para trabalho que não é numa viatura (arrumações, gestão…). As horas feitas numa mota ou carro
          registam-se na Oficina e aparecem aqui sozinhas.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <span className="field-label">Data</span>
          <input name="work_date" type="date" defaultValue={todayISO()} className="field" required />
        </div>
        <div>
          <span className="field-label">Início</span>
          <input name="start_time" type="time" defaultValue={nowHM()} className="field" required />
        </div>
        <div>
          <span className="field-label">Fim</span>
          <input name="end_time" type="time" className="field" />
        </div>
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-sm text-paper/70">
        <input type="checkbox" name="overnight" className="h-4 w-4 shrink-0 accent-accent" />
        Terminou no dia seguinte (passou da meia-noite)
      </label>
      <div>
        <span className="field-label">{onVehicle ? "Trabalho realizado (opcional)" : "Tarefa"}</span>
        <textarea
          name="description"
          rows={2}
          required={!onVehicle}
          maxLength={500}
          placeholder="Ex.: Limpeza da oficina; atendimento a clientes; ida buscar peças…"
          className="field"
        />
      </div>
      <button type="submit" disabled={pending} className="btn-primary w-full sm:w-auto">
        {pending ? "A guardar…" : "Registar"}
      </button>
    </form>
  );
}

/** Onde foi o trabalho: na oficina (arrumações, gestão) ou numa viatura. */
function VehiclePicker({
  value,
  onChange,
  vehicles,
  name,
}: {
  value: string;
  onChange: (v: string) => void;
  vehicles: PickableVehicle[];
  name?: string;
}) {
  const inWs = vehicles.filter((v) => v.inWorkshop);
  const rest = vehicles.filter((v) => !v.inWorkshop);
  return (
    <label className="block">
      <span className="field-label">Onde</span>
      <select name={name} value={value} onChange={(e) => onChange(e.target.value)} className="field">
        <option value="oficina">🔧 Oficina (arrumações, gestão…)</option>
        {inWs.length > 0 && (
          <optgroup label="Viaturas na oficina">
            {inWs.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </optgroup>
        )}
        {rest.length > 0 && (
          <optgroup label="Outras viaturas">
            {rest.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );
}

/**
 * Lista das horas, por dia. As de viatura ligam à viatura na Oficina (é lá que
 * se corrigem); as outras tarefas corrigem-se aqui ao tocar nelas, e o ✕ apaga.
 */
export function HoursList({
  entries,
  people,
  canOpenWorkshop,
  currentUserId,
  isAdmin,
  manageableVehicle = [],
  vehicles = [],
}: {
  entries: HoursEntry[];
  /** Registos de viatura que quem vê pode corrigir/apagar (os seus e os de quem está abaixo). */
  manageableVehicle?: string[];
  /** Viaturas para mudar a viatura de um registo ao corrigi-lo. */
  vehicles?: PickableVehicle[];
  /** Nomes das pessoas, quando se veem as horas de mais do que uma. */
  people?: Record<string, string>;
  canOpenWorkshop: boolean;
  /** Corrige e apaga os próprios registos; o administrador, os de todos. */
  currentUserId: string;
  isAdmin: boolean;
}) {
  if (!entries.length) {
    return (
      <div className="card grid place-items-center p-12 text-center">
        <p className="text-3xl">⏱️</p>
        <p className="mt-2 text-sm text-paper/50">Sem horas para estes filtros.</p>
      </div>
    );
  }

  const days = new Map<string, HoursEntry[]>();
  for (const e of entries) days.set(e.date, [...(days.get(e.date) ?? []), e]);

  return (
    <div className="space-y-5">
      {[...days.entries()].map(([date, list]) => (
        <section key={date}>
          <header className="mb-2 flex items-baseline justify-between gap-3 px-1">
            <h3 className="text-sm font-semibold capitalize text-paper">
              {new Date(`${date}T12:00:00`).toLocaleDateString("pt-PT", {
                weekday: "long",
                day: "2-digit",
                month: "long",
              })}
            </h3>
            <span className="text-xs text-paper/50">
              {h(Math.round(list.reduce((s, e) => s + e.hours, 0) * 100) / 100)}
            </span>
          </header>
          <ul className="space-y-2">
            {list.map((e) => (
              <HoursRow
                key={`${e.kind}-${e.id}`}
                entry={e}
                people={people}
                canOpenWorkshop={canOpenWorkshop}
                canEdit={
                  e.kind === "other" ? isAdmin || e.personId === currentUserId : manageableVehicle.includes(e.id)
                }
                vehicles={vehicles}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Um registo: toque numa tarefa (não de viatura) para a corrigir ali mesmo. */
function HoursRow({
  entry: e,
  people,
  canOpenWorkshop,
  canEdit,
  vehicles,
}: {
  entry: HoursEntry;
  people?: Record<string, string>;
  canOpenWorkshop: boolean;
  canEdit: boolean;
  vehicles: PickableVehicle[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");

  function remove() {
    if (!confirm("Apagar este registo de horas?")) return;
    startTransition(async () => {
      const res = e.kind === "vehicle" ? await deleteWorklog(e.id) : await deleteTimeEntry(e.id);
      if (res.ok) {
        toast.success("Registo apagado.");
        router.refresh();
      } else {
        toast.error(res.error ?? "Erro ao apagar.");
      }
    });
  }

  function save(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    fd.set("id", e.id);
    startTransition(async () => {
      setError("");
      const res = e.kind === "vehicle" ? await updateWorklog(fd) : await updateTimeEntry(fd);
      if (!res.ok) return setError(res.error ?? "Não foi possível guardar.");
      toast.success("Horas corrigidas.");
      setEditing(false);
      router.refresh();
    });
  }

  if (editing)
    return (
      <li className="card p-4">
        <form onSubmit={save}>
          <fieldset disabled={pending} className="space-y-3">
            {e.kind === "vehicle" && e.vehicle && (
              <label className="block">
                <span className="field-label">Viatura</span>
                <select name="car_id" defaultValue={e.vehicle.id} className="field">
                  {!vehicles.some((v) => v.id === e.vehicle!.id) && <option value={e.vehicle.id}>{e.vehicle.label}</option>}
                  {vehicles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <span className="field-label">Data</span>
                <input name="work_date" type="date" defaultValue={e.date} className="field" required />
              </div>
              <div>
                <span className="field-label">Início</span>
                <input name="start_time" type="time" defaultValue={e.start} className="field" required />
              </div>
              <div>
                <span className="field-label">Fim</span>
                <input name="end_time" type="time" defaultValue={e.end ?? ""} className="field" />
              </div>
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-paper/70">
              <input
                type="checkbox"
                name="overnight"
                defaultChecked={!!e.end && e.end < e.start}
                className="h-4 w-4 shrink-0 accent-accent"
              />
              Terminou no dia seguinte (passou da meia-noite)
            </label>
            <div>
              <span className="field-label">{e.kind === "vehicle" ? "Trabalho realizado" : "Tarefa"}</span>
              <textarea
                name="description"
                rows={2}
                required={e.kind === "other"}
                maxLength={500}
                defaultValue={e.kind === "vehicle" && e.description === "Trabalho na viatura" ? "" : e.description}
                className="field"
                autoFocus
              />
            </div>
            {error && (
              <p role="alert" className="text-sm text-red-300">
                {error}
              </p>
            )}
            <div className="flex gap-2">
              <button type="submit" className="btn-primary">
                {pending ? "A guardar…" : "Guardar"}
              </button>
              <button type="button" className="btn-ghost" onClick={() => (setError(""), setEditing(false))}>
                Cancelar
              </button>
            </div>
          </fieldset>
        </form>
      </li>
    );

  const details = (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-mono text-sm text-paper/70">
          {e.start}
          {e.end ? ` – ${e.end}` : " (em curso)"}
        </span>
        <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs font-semibold text-paper">
          {h(e.hours)}
        </span>
        {e.vehicle &&
          (canOpenWorkshop ? (
            <Link
              href={`/admin/oficina/${e.vehicle.id}`}
              className="rounded-full border border-white/15 px-2 py-0.5 text-xs text-paper/70 hover:border-accent hover:text-accent"
            >
              ⚒ {e.vehicle.label}
            </Link>
          ) : (
            <span className="rounded-full border border-white/15 px-2 py-0.5 text-xs text-paper/70">
              ⚒ {e.vehicle.label}
            </span>
          ))}
        {people && e.personId && <span className="text-xs text-paper/50">{people[e.personId] ?? "—"}</span>}
        {people && !e.personId && (
          <span className="text-xs text-paper/50">
            {e.personName ? `${e.personName} (apagado)` : "Utilizador apagado"}
          </span>
        )}
      </div>
      <p className="mt-1 text-sm text-paper/60">
        {e.description}
        {canEdit && (
          <span aria-hidden className="ml-1 text-xs text-paper/30 group-hover:text-accent">
            ✎
          </span>
        )}
      </p>
    </>
  );

  return (
    <li className="card flex items-start gap-3 p-4">
      {canEdit ? (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="group min-w-0 flex-1 text-left"
          title="Corrigir horas"
        >
          {details}
        </button>
      ) : (
        <div className="min-w-0 flex-1">{details}</div>
      )}
      {canEdit && (
        <button
          type="button"
          disabled={pending}
          onClick={remove}
          aria-label="Apagar registo"
          className="shrink-0 rounded-md px-2 py-1 text-xs text-paper/40 hover:bg-red-500/15 hover:text-red-300"
        >
          ✕
        </button>
      )}
    </li>
  );
}
