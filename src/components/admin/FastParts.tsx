"use client";

import { useEffect, useRef } from "react";
import {
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  FAST_STATUS_LABEL,
  type FastEntry,
  type FastRun,
  type FastStatus,
  type FastVehicleType,
  type Overview,
} from "@/lib/fb-fast";

/** Peças visuais do separador Partilhas → Fast (sem estado próprio). */

export const STATUS_CLASS: Record<FastStatus, string> = {
  confirmed: "bg-emerald-500/15 text-emerald-300",
  pending: "bg-sky-500/15 text-sky-300",
  uncertain: "bg-amber-500/15 text-amber-300",
  rate_limited: "bg-rose-500/15 text-rose-300",
  failed: "bg-rose-500/15 text-rose-300",
  attention: "bg-amber-500/15 text-amber-300",
};

export function when(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("pt-PT", {
    timeZone: "Europe/Lisbon",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const time = d.toLocaleTimeString("pt-PT", {
    timeZone: "Europe/Lisbon",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${day} às ${time}`;
}

export function hour(iso: string): string {
  return new Date(iso).toLocaleTimeString("pt-PT", {
    timeZone: "Europe/Lisbon",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function typeLabel(t: FastVehicleType): string {
  return t === "motorcycle" ? "Mota" : "Carro";
}

export function TypeIcon({
  type,
  className = "h-4 w-4",
}: {
  type: FastVehicleType;
  className?: string;
}) {
  return type === "motorcycle" ? (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className={className}
      aria-hidden
    >
      <circle cx="5.5" cy="16.5" r="3.5" />
      <circle cx="18.5" cy="16.5" r="3.5" />
      <path
        d="M5.5 16.5 9 10h5l4.5 6.5M14 10l-1.5-3H16"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ) : (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className={className}
      aria-hidden
    >
      <path
        d="M3 15v-3l2-5h14l2 5v3a1 1 0 0 1-1 1h-1M3 15a1 1 0 0 0 1 1h1m0 0a2 2 0 1 0 4 0m-4 0a2 2 0 1 1 4 0m0 0h6m0 0a2 2 0 1 0 4 0m-4 0a2 2 0 1 1 4 0M4 12h16"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// ---- Análise ---------------------------------------------------------------

export function StatTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
}) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
      <p className="text-xs uppercase tracking-wide text-paper/45">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-paper">
        {value}
      </p>
      {hint && <p className="mt-0.5 text-xs text-paper/45">{hint}</p>}
    </div>
  );
}

const AXIS = { fill: "rgb(var(--paper) / 0.5)", fontSize: 11 };

function ChartTip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { value?: number }[];
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-white/10 bg-ink px-3 py-2 text-xs text-paper shadow-lg">
      <p className="mb-0.5 font-medium">{label}</p>
      <p className="text-paper/70">
        Publicações:{" "}
        <span className="font-semibold text-paper">
          {payload[0]?.value ?? 0}
        </span>
      </p>
    </div>
  );
}

export function OverviewPanel({ data }: { data: Overview }) {
  const any = data.perDay.some((d) => d.published > 0);
  return (
    <section
      aria-label="Análise"
      className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]"
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatTile
          label="Publicadas"
          value={data.published}
          hint={`${data.attempts} tentativas`}
        />
        <StatTile label="Hoje" value={data.today} hint="publicadas hoje" />
        <StatTile
          label="Sucesso"
          value={data.successRate === null ? "—" : `${data.successRate}%`}
          hint="publicadas / tentativas"
        />
        <StatTile
          label="Grupos"
          value={data.groups}
          hint="na conta do Facebook"
        />
        <StatTile
          label="Aderidos"
          value={data.joined}
          hint="entradas e pedidos"
        />
        <StatTile label="Execuções" value={data.runs} />
      </div>
      <div className="card p-4">
        <p className="text-sm font-medium text-paper/80">
          Publicações por dia · últimos 14 dias
        </p>
        <div className="mt-3 h-40">
          {any ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={data.perDay}
                margin={{ top: 4, right: 0, bottom: 0, left: -24 }}
              >
                <XAxis
                  dataKey="label"
                  tick={AXIS}
                  axisLine={false}
                  tickLine={false}
                  interval="preserveStartEnd"
                  minTickGap={12}
                />
                <YAxis
                  tick={AXIS}
                  axisLine={false}
                  tickLine={false}
                  allowDecimals={false}
                  width={40}
                />
                <Tooltip
                  content={<ChartTip />}
                  cursor={{ fill: "rgb(var(--paper) / 0.05)" }}
                />
                <Bar
                  dataKey="published"
                  fill="var(--accent)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={22}
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p className="grid h-full place-items-center text-sm text-paper/40">
              Ainda sem publicações nos últimos 14 dias.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

/** Barra de progresso simples (0–1). */
export function Meter({ value, label }: { value: number; label: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-1.5 overflow-hidden rounded-full bg-white/10"
    >
      <div
        className="h-full rounded-full bg-accent transition-[width] duration-500"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

// ---- Listas ------------------------------------------------------------------

export function EntriesList({ entries }: { entries: FastEntry[] }) {
  return (
    <ol className="divide-y divide-white/5">
      {entries.map((e, i) => (
        <li
          key={`${e.groupKey}-${i}`}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
        >
          <span className="w-6 text-right text-xs tabular-nums text-paper/40">
            {i + 1}.
          </span>
          <span className="min-w-0 flex-1 truncate text-paper">
            {e.groupUrl ? (
              <a
                href={e.groupUrl}
                target="_blank"
                rel="noreferrer"
                className="hover:underline"
              >
                {e.groupName}
              </a>
            ) : (
              e.groupName
            )}
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[e.status]}`}
            title={e.reason}
          >
            {FAST_STATUS_LABEL[e.status]}
          </span>
          {e.postUrl && (
            <a
              href={e.postUrl}
              target="_blank"
              rel="noreferrer"
              className="text-xs text-paper/50 underline hover:text-paper"
            >
              Ver publicação
            </a>
          )}
          <span className="text-xs tabular-nums text-paper/40">
            {hour(e.at)}
          </span>
          {/* Porque não foi publicado, à vista (antes só ao passar o rato). */}
          {e.reason && e.status !== "confirmed" && e.status !== "pending" && (
            <p className="w-full pl-9 text-xs text-paper/50">{e.reason}</p>
          )}
        </li>
      ))}
    </ol>
  );
}

export function Modal({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  // O painel redesenha-se (ex.: a cada leitura do servidor) com um onClose novo:
  // guardado num ref, o foco vai para «Fechar» só ao abrir, e não a meio da escrita.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) =>
      e.key === "Escape" && onCloseRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="fast-modal-title"
        className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-3xl border border-white/10 bg-ink-muted p-6 text-paper shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="fast-modal-title" className="text-lg font-semibold">
              {title}
            </h2>
            {subtitle && (
              <p className="mt-1 text-sm text-paper/60">{subtitle}</p>
            )}
          </div>
          <button
            ref={closeRef}
            type="button"
            className="btn-ghost"
            onClick={onClose}
          >
            Fechar
          </button>
        </div>
        <div className="mt-4 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

export function RunDialog({
  run,
  onClose,
  onDelete,
}: {
  run: FastRun;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const ok = run.entries.filter(
    (e) => e.status === "confirmed" || e.status === "pending",
  ).length;
  return (
    <Modal
      title={`Execução ${run.number}`}
      subtitle={`No dia ${when(run.startedAt)} · ${run.adName} (${typeLabel(run.adType)}) · ${ok} de ${run.entries.length} publicadas`}
      onClose={onClose}
    >
      {run.entries.length ? (
        <EntriesList entries={run.entries} />
      ) : (
        <p className="text-sm text-paper/50">Sem grupos.</p>
      )}
      {onDelete && (
        <div className="mt-4 flex justify-end border-t border-white/10 pt-4">
          <button
            type="button"
            className="btn-ghost text-sm text-red-300 hover:text-red-200"
            onClick={onDelete}
          >
            Apagar execução
          </button>
        </div>
      )}
    </Modal>
  );
}

/** Interruptor em forma de pílula (filtros, dias da semana). */
export function Chip({
  checked,
  onChange,
  children,
  title,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: React.ReactNode;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <label
      title={title}
      className={`cursor-pointer select-none rounded-full border px-3 py-1.5 text-sm transition-colors ${
        checked
          ? "border-accent bg-accent/25 font-medium text-paper"
          : "border-white/10 text-paper/45 hover:text-paper/80"
      } ${disabled ? "pointer-events-none opacity-60" : ""}`}
    >
      <input
        type="checkbox"
        className="sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {children}
    </label>
  );
}
