"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  EMPTY_FAST_STATE,
  FAST_KIND_LABEL,
  FAST_STATUS_LABEL,
  MAX_BATCH,
  archiveCurrent,
  doneKeys,
  eligibleGroups,
  fastGroupKind,
  formatPrice,
  isFastEligible,
  nextBatch,
  nextRunNumber,
  parseFastState,
  parsePrice,
  shouldStop,
  type FastAd,
  type FastEntry,
  type FastFilters,
  type FastGroup,
  type FastRun,
  type FastState,
  type FastStatus,
  type FastVehicleType,
} from "@/lib/fb-fast";
import { cleanScannedGroups, isFacebookUrl, isOlderVersion } from "@/lib/fb-shares";
import { fastHello, fastReadGroups, fastShare } from "@/lib/fb-fast-extension";

type ExtState =
  | { state: "checking" }
  | { state: "missing" }
  | { state: "not_paired"; version: string }
  | { state: "ready"; version: string; fbUserId: string | null };

/** Pausa entre grupos (segundos): o Facebook trava quem publica depressa demais. */
const GAP_SECONDS = 10;

const FILTERS: { key: keyof FastFilters; label: string; hint: string }[] = [
  { key: "dedicated", label: "Dedicados", hint: "Grupos de carros para um carro, de motas para uma mota (e «carros e motas»)" },
  { key: "general", label: "Gerais", hint: "Compra e venda, marketplace, classificados" },
  { key: "untyped", label: "Sem tipo", hint: "O nome não diz se é de viaturas nem de vendas" },
  { key: "classic", label: "Clássicos", hint: "Clássicos, vintage, antigos" },
  { key: "parts", label: "Peças", hint: "Peças, desmanches, acessórios" },
];

const STATUS_CLASS: Record<FastStatus, string> = {
  confirmed: "bg-emerald-500/15 text-emerald-300",
  pending: "bg-sky-500/15 text-sky-300",
  uncertain: "bg-amber-500/15 text-amber-300",
  rate_limited: "bg-rose-500/15 text-rose-300",
  failed: "bg-rose-500/15 text-rose-300",
  attention: "bg-amber-500/15 text-amber-300",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function when(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", year: "numeric" });
  const time = d.toLocaleTimeString("pt-PT", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit" });
  return `${day} às ${time}`;
}

function typeLabel(t: FastVehicleType): string {
  return t === "motorcycle" ? "Mota" : "Carro";
}

export function FastSharesPanel({
  userId,
  extensionZip,
  extensionVersion,
}: {
  userId: string;
  extensionZip: string;
  extensionVersion: string;
}) {
  const storageKey = `cm-partilhas-fast:${userId}`;
  const [state, setState] = useState<FastState>(EMPTY_FAST_STATE);
  const [loaded, setLoaded] = useState(false);
  const [ext, setExt] = useState<ExtState>({ state: "checking" });
  const [running, setRunning] = useState(false);
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; group: string | null; countdown: number }>({
    done: 0,
    total: 0,
    group: null,
    countdown: 0,
  });
  const [openRun, setOpenRun] = useState<FastRun | null>(null);
  const [showGroups, setShowGroups] = useState(false);
  const stopRef = useRef(false);

  // Formulário do anúncio.
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [type, setType] = useState<FastVehicleType>("car");

  // O estado fica no browser de quem usa a página (por utilizador).
  useEffect(() => {
    try {
      setState(parseFastState(window.localStorage.getItem(storageKey)));
    } catch {
      setState(EMPTY_FAST_STATE);
    }
    setLoaded(true);
  }, [storageKey]);

  useEffect(() => {
    if (!loaded) return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(state));
    } catch {
      // Sem espaço ou modo privado: continua só em memória.
    }
  }, [state, loaded, storageKey]);

  const checkExtension = useCallback(async () => {
    setExt({ state: "checking" });
    try {
      const h = await fastHello();
      setExt(h.paired ? { state: "ready", version: h.version, fbUserId: h.fbUserId } : { state: "not_paired", version: h.version });
    } catch {
      setExt({ state: "missing" });
    }
  }, []);

  useEffect(() => {
    void checkExtension();
  }, [checkExtension]);

  const ad = state.ads.find((a) => a.id === state.selectedAdId) ?? null;
  const excluded = useMemo(() => new Set(state.excluded), [state.excluded]);
  const current = state.current;
  const done = useMemo(() => doneKeys(current), [current]);
  const eligible = useMemo(
    () => (ad ? eligibleGroups(state.groups, ad.type, state.filters, excluded) : []),
    [ad, state.groups, state.filters, excluded],
  );
  const remaining = eligible.filter((g) => !done.has(g.key)).length;
  const runLocked = !!current && current.entries.length > 0;
  const canUseExtension = ext.state === "ready" && !!ext.fbUserId;

  // ---- Anúncios -------------------------------------------------------------

  function saveAd(e: React.FormEvent) {
    e.preventDefault();
    const link = url.trim();
    if (!isFacebookUrl(link)) {
      toast.error("O link tem de ser de um anúncio do Facebook (https://www.facebook.com/…).");
      return;
    }
    if (!name.trim()) {
      toast.error("Dê um nome ao anúncio.");
      return;
    }
    const newAd: FastAd = {
      id: newId(),
      url: link,
      name: name.trim().slice(0, 200),
      price: parsePrice(price),
      type,
      createdAt: new Date().toISOString(),
    };
    setState((s) => ({
      ...s,
      ads: [newAd, ...s.ads],
      selectedAdId: s.current && s.current.entries.length ? s.selectedAdId : newAd.id,
    }));
    setUrl("");
    setName("");
    setPrice("");
    toast.success("Anúncio guardado.");
  }

  function removeAd(id: string) {
    if (current?.adId === id && runLocked) {
      toast.error("Este anúncio tem uma execução em curso. Carregue em «Começar de novo» primeiro.");
      return;
    }
    setState((s) => ({ ...s, ads: s.ads.filter((a) => a.id !== id), selectedAdId: s.selectedAdId === id ? null : s.selectedAdId }));
  }

  function selectAd(id: string) {
    if (runLocked && current?.adId !== id) {
      toast.error("Há uma execução em curso. Carregue em «Começar de novo» para mudar de anúncio.");
      return;
    }
    setState((s) => ({ ...s, selectedAdId: id }));
  }

  // ---- Grupos ---------------------------------------------------------------

  async function readGroups(): Promise<FastGroup[] | null> {
    setReading(true);
    try {
      const r = await fastReadGroups();
      const groups = cleanScannedGroups(r.groups);
      if (!groups.length) throw new Error("Não encontrei grupos na conta do Facebook.");
      setState((s) => ({ ...s, groups, groupsReadAt: new Date().toISOString() }));
      toast.success(`${groups.length} grupos lidos do Facebook.`);
      return groups;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não consegui ler os grupos.");
      return null;
    } finally {
      setReading(false);
    }
  }

  function toggleExcluded(key: string) {
    setState((s) => ({
      ...s,
      excluded: s.excluded.includes(key) ? s.excluded.filter((k) => k !== key) : [...s.excluded, key],
    }));
  }

  // ---- Execução -------------------------------------------------------------

  async function share() {
    if (!ad || running) return;
    stopRef.current = false;
    setRunning(true);
    try {
      let groups = state.groups;
      if (!groups.length) {
        const read = await readGroups();
        if (!read) return;
        groups = read;
      }

      // A execução em curso (ou uma nova para este anúncio).
      let run = state.current;
      if (!run || run.adId !== ad.id) {
        run = {
          id: newId(),
          number: nextRunNumber(state),
          adId: ad.id,
          adName: ad.name,
          adUrl: ad.url,
          adType: ad.type,
          startedAt: new Date().toISOString(),
          endedAt: null,
          entries: [],
        };
        const fresh = run;
        setState((s) => ({ ...archiveCurrent(s, new Date()), current: fresh }));
      }

      const batch = nextBatch(groups, ad.type, state.filters, excluded, run, state.batchSize);
      if (!batch.length) {
        toast.info("Não há mais grupos para este anúncio nesta execução. Carregue em «Começar de novo» para recomeçar.");
        return;
      }

      const runId = run.id;
      let previous: FastStatus | null = null;
      let published = 0;
      for (let i = 0; i < batch.length; i++) {
        const g = batch[i]!;
        setProgress({ done: i, total: batch.length, group: g.name, countdown: 0 });
        let entry: FastEntry;
        let stop = false;
        try {
          const r = await fastShare(ad.url, g.name, g.url);
          entry = {
            groupKey: g.key,
            groupName: g.name,
            groupUrl: g.url,
            status: r.status,
            reason: r.reason,
            ...(r.postUrl ? { postUrl: r.postUrl } : {}),
            at: new Date().toISOString(),
          };
          stop = shouldStop(r, previous);
        } catch (e) {
          entry = {
            groupKey: g.key,
            groupName: g.name,
            groupUrl: g.url,
            status: "attention",
            reason: e instanceof Error ? e.message : "A extensão Fast falhou.",
            at: new Date().toISOString(),
          };
          stop = true;
        }
        previous = entry.status;
        if (entry.status === "confirmed" || entry.status === "pending") published++;
        setState((s) =>
          s.current && s.current.id === runId ? { ...s, current: { ...s.current, entries: [...s.current.entries, entry] } } : s,
        );
        if (stop) {
          toast.error(`Parei em «${g.name}»: ${entry.reason || FAST_STATUS_LABEL[entry.status]}`);
          break;
        }
        if (stopRef.current || i === batch.length - 1) continue;
        for (let left = GAP_SECONDS; left > 0 && !stopRef.current; left--) {
          setProgress({ done: i + 1, total: batch.length, group: null, countdown: left });
          await sleep(1000);
        }
        if (stopRef.current) break;
      }
      toast.success(`Lote terminado: ${published} publicado${published === 1 ? "" : "s"}.`);
    } finally {
      setRunning(false);
      setProgress({ done: 0, total: 0, group: null, countdown: 0 });
    }
  }

  function startOver() {
    if (running) return;
    setState((s) => archiveCurrent(s, new Date()));
    toast.success("Execução guardada no histórico. Pode começar de novo.");
  }

  function clearHistory() {
    if (!window.confirm("Apagar todo o histórico de execuções deste browser?")) return;
    setState((s) => ({ ...s, history: [] }));
  }

  if (!loaded) return <p className="text-sm text-paper/50">A carregar…</p>;

  const batchOptions = [1, 2, 3, 5, 8, 10, 15, 20, 30, MAX_BATCH];

  return (
    <div className="space-y-6">
      <ExtensionCard ext={ext} zip={extensionZip} version={extensionVersion} onRetry={() => void checkExtension()} />

      <div className="grid gap-6 lg:grid-cols-2">
        {/* 1. O anúncio */}
        <section className="card space-y-4 p-5">
          <div>
            <h2 className="text-lg font-semibold text-paper">1. Anúncio</h2>
            <p className="mt-1 text-sm text-paper/50">Cole o link do anúncio no Facebook, dê-lhe um nome e o valor, e guarde.</p>
          </div>
          <form onSubmit={saveAd} className="space-y-3">
            <label className="block text-sm">
              <span className="field-label">Link do anúncio</span>
              <input
                className="field mt-1"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://www.facebook.com/…"
                inputMode="url"
                required
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
              <label className="block text-sm">
                <span className="field-label">Nome</span>
                <input className="field mt-1" value={name} onChange={(e) => setName(e.target.value)} placeholder="BMW 320d 2019" required />
              </label>
              <label className="block text-sm">
                <span className="field-label">Valor (€)</span>
                <input className="field mt-1" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="numeric" placeholder="18 500" />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div role="radiogroup" aria-label="Tipo" className="flex gap-1 rounded-full border border-white/10 p-1">
                {(["car", "motorcycle"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="radio"
                    aria-checked={type === t}
                    onClick={() => setType(t)}
                    className={`rounded-full px-4 py-1.5 text-sm ${type === t ? "bg-accent text-ink" : "text-paper/60 hover:text-paper"}`}
                  >
                    {typeLabel(t)}
                  </button>
                ))}
              </div>
              <button type="submit" className="btn-primary ml-auto">
                Guardar
              </button>
            </div>
          </form>

          {state.ads.length > 0 && (
            <ul className="space-y-2">
              {state.ads.map((a) => {
                const active = a.id === state.selectedAdId;
                return (
                  <li
                    key={a.id}
                    className={`flex items-center gap-3 rounded-2xl border px-3 py-2 ${
                      active ? "border-accent/60 bg-accent/10" : "border-white/10"
                    }`}
                  >
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => selectAd(a.id)} aria-pressed={active}>
                      <span className="block truncate text-sm font-medium text-paper">{a.name}</span>
                      <span className="block text-xs text-paper/50">
                        {typeLabel(a.type)}
                        {a.price !== null ? ` · ${formatPrice(a.price)}` : ""}
                      </span>
                    </button>
                    <a href={a.url} target="_blank" rel="noreferrer" className="text-xs text-paper/50 underline hover:text-paper">
                      Abrir
                    </a>
                    <button type="button" className="text-xs text-paper/40 hover:text-rose-300" onClick={() => removeAd(a.id)}>
                      Apagar
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* 2. Partilhar */}
        <section className="card space-y-4 p-5">
          <div>
            <h2 className="text-lg font-semibold text-paper">2. Partilhar</h2>
            <p className="mt-1 text-sm text-paper/50">
              {ad ? (
                <>
                  <span className="text-paper">{ad.name}</span> · {typeLabel(ad.type)}
                  {ad.price !== null ? ` · ${formatPrice(ad.price)}` : ""}
                </>
              ) : (
                "Escolha um anúncio na lista ao lado."
              )}
            </p>
          </div>

          <fieldset className="space-y-2" disabled={running}>
            <legend className="field-label">Onde publicar</legend>
            <div className="flex flex-wrap gap-2">
              {FILTERS.map((f) => (
                <label
                  key={f.key}
                  title={f.hint}
                  className={`cursor-pointer rounded-full border px-3 py-1.5 text-sm ${
                    state.filters[f.key] ? "border-accent/60 bg-accent/10 text-paper" : "border-white/10 text-paper/50"
                  }`}
                >
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={state.filters[f.key]}
                    onChange={(e) => setState((s) => ({ ...s, filters: { ...s.filters, [f.key]: e.target.checked } }))}
                  />
                  {f.label}
                </label>
              ))}
            </div>
            <p className="text-xs text-paper/40">
              Um carro nunca vai para grupos de motas, e uma mota nunca vai para grupos de carros.
            </p>
          </fieldset>

          <label className="flex items-center gap-3 text-sm text-paper/70">
            Grupos de cada vez
            <select
              className="field h-10 !w-28"
              value={state.batchSize}
              disabled={running}
              onChange={(e) => setState((s) => ({ ...s, batchSize: Number(e.target.value) }))}
            >
              {batchOptions.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>

          <p className="text-sm text-paper/60">
            {state.groups.length ? (
              <>
                {state.groups.length} grupos na conta
                {ad ? ` · ${eligible.length} servem a este anúncio · ${remaining} por partilhar nesta execução` : ""}
              </>
            ) : (
              "Ainda não li os grupos da sua conta do Facebook (leio-os ao partilhar pela primeira vez)."
            )}
          </p>

          <div className="flex flex-wrap gap-2">
            {running ? (
              <button type="button" className="btn-ghost" onClick={() => (stopRef.current = true)}>
                Parar depois deste grupo
              </button>
            ) : (
              <button
                type="button"
                className="btn-primary"
                disabled={!ad || !canUseExtension || reading || (state.groups.length > 0 && remaining === 0)}
                onClick={() => void share()}
              >
                Partilhar {state.groups.length ? `(${Math.min(state.batchSize, remaining)})` : ""}
              </button>
            )}
            <button type="button" className="btn-ghost" disabled={running || !current} onClick={startOver}>
              Começar de novo
            </button>
            <button type="button" className="btn-ghost" disabled={running || reading || !canUseExtension} onClick={() => void readGroups()}>
              {reading ? "A ler grupos…" : "Ler grupos"}
            </button>
          </div>

          {running && (
            <p className="text-sm text-paper/70" aria-live="polite">
              {progress.done} de {progress.total}
              {progress.group ? ` · a partilhar em «${progress.group}»…` : ""}
              {progress.countdown ? ` · próximo grupo dentro de ${progress.countdown} s` : ""}
            </p>
          )}
          <p className="text-xs text-paper/40">
            Deixe esta página aberta enquanto partilha. A janela do Facebook abre à parte; não mexa nela durante a partilha.
          </p>
        </section>
      </div>

      {/* A execução em curso */}
      <section className="card space-y-3 p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold text-paper">
            {current ? `Execução ${current.number} — em curso` : "Execução em curso"}
          </h2>
          {current && (
            <span className="text-xs text-paper/50">
              {current.adName} · iniciada {when(current.startedAt)}
            </span>
          )}
        </div>
        {current && current.entries.length ? (
          <EntriesList entries={current.entries} />
        ) : (
          <p className="text-sm text-paper/50">Ainda nada partilhado. Escolha o anúncio e carregue em «Partilhar».</p>
        )}
      </section>

      {/* Os grupos e o que serve a cada anúncio */}
      {state.groups.length > 0 && (
        <section className="card p-5">
          <button
            type="button"
            className="flex w-full items-center justify-between text-left"
            onClick={() => setShowGroups((v) => !v)}
            aria-expanded={showGroups}
          >
            <span className="text-lg font-semibold text-paper">Grupos ({state.groups.length})</span>
            <span className="text-sm text-paper/50">{showGroups ? "Esconder" : "Ver e excluir grupos"}</span>
          </button>
          {showGroups && (
            <ul className="mt-4 max-h-[28rem] divide-y divide-white/5 overflow-y-auto">
              {state.groups.map((g) => {
                const kind = fastGroupKind(g.name);
                const off = excluded.has(g.key);
                const fits = ad ? isFastEligible(kind, ad.type, state.filters) : null;
                return (
                  <li key={g.key} className="flex items-center gap-3 py-2 text-sm">
                    <span className={`min-w-0 flex-1 truncate ${off || fits === false ? "text-paper/35" : "text-paper"}`}>{g.name}</span>
                    <span className="rounded-full bg-white/5 px-2 py-0.5 text-xs text-paper/60">{FAST_KIND_LABEL[kind]}</span>
                    {done.has(g.key) && <span className="text-xs text-emerald-300">já nesta execução</span>}
                    <button type="button" className="text-xs text-paper/50 underline hover:text-paper" onClick={() => toggleExcluded(g.key)}>
                      {off ? "Incluir" : "Excluir"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* Histórico */}
      <section className="space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-semibold text-paper">Histórico</h2>
          {state.history.length > 0 && (
            <button type="button" className="text-xs text-paper/40 hover:text-rose-300" onClick={clearHistory}>
              Apagar histórico
            </button>
          )}
        </div>
        {state.history.length ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {state.history.map((r) => {
              const ok = r.entries.filter((e) => e.status === "confirmed" || e.status === "pending").length;
              return (
                <button
                  key={r.id}
                  type="button"
                  className="card p-4 text-left transition-colors hover:border-accent/50"
                  onClick={() => setOpenRun(r)}
                >
                  <span className="block font-medium text-paper">Execução {r.number}</span>
                  <span className="block text-sm text-paper/60">no dia {when(r.startedAt)}</span>
                  <span className="mt-2 block truncate text-xs text-paper/50">{r.adName}</span>
                  <span className="block text-xs text-paper/50">
                    {r.entries.length} grupo{r.entries.length === 1 ? "" : "s"} · {ok} publicado{ok === 1 ? "" : "s"}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-sm text-paper/50">As execuções terminadas com «Começar de novo» aparecem aqui.</p>
        )}
      </section>

      {openRun && <RunDialog run={openRun} onClose={() => setOpenRun(null)} />}
    </div>
  );
}

function EntriesList({ entries }: { entries: FastEntry[] }) {
  return (
    <ol className="divide-y divide-white/5">
      {entries.map((e, i) => (
        <li key={`${e.groupKey}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
          <span className="w-6 text-right text-xs text-paper/40">{i + 1}.</span>
          <span className="min-w-0 flex-1 truncate text-paper">
            {e.groupUrl ? (
              <a href={e.groupUrl} target="_blank" rel="noreferrer" className="hover:underline">
                {e.groupName}
              </a>
            ) : (
              e.groupName
            )}
          </span>
          <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[e.status]}`} title={e.reason}>
            {FAST_STATUS_LABEL[e.status]}
          </span>
          {e.postUrl && (
            <a href={e.postUrl} target="_blank" rel="noreferrer" className="text-xs text-paper/50 underline hover:text-paper">
              Ver publicação
            </a>
          )}
          <span className="text-xs text-paper/40">
            {new Date(e.at).toLocaleTimeString("pt-PT", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit" })}
          </span>
        </li>
      ))}
    </ol>
  );
}

function RunDialog({ run, onClose }: { run: FastRun; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="fast-run-title"
        className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-3xl border border-white/10 bg-ink-muted p-6 text-paper shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="fast-run-title" className="text-lg font-semibold">
              Execução {run.number}
            </h2>
            <p className="mt-1 text-sm text-paper/60">
              No dia {when(run.startedAt)} · {run.adName} ({typeLabel(run.adType)})
            </p>
          </div>
          <button ref={closeRef} type="button" className="btn-ghost" onClick={onClose}>
            Fechar
          </button>
        </div>
        <div className="mt-4 overflow-y-auto">
          {run.entries.length ? <EntriesList entries={run.entries} /> : <p className="text-sm text-paper/50">Sem grupos.</p>}
        </div>
      </div>
    </div>
  );
}

function ExtensionCard({
  ext,
  zip,
  version,
  onRetry,
}: {
  ext: ExtState;
  zip: string;
  version: string;
  onRetry: () => void;
}) {
  const download = (
    <a href={zip} download className="btn-ghost">
      Descarregar extensão Fast (v{version})
    </a>
  );
  let body: React.ReactNode;
  if (ext.state === "checking") body = <p className="text-sm text-paper/60">A procurar a extensão Fast…</p>;
  else if (ext.state === "missing")
    body = (
      <p className="text-sm text-paper/70">
        A extensão <strong>CoreMotors Partilhas Fast</strong> não está instalada neste Chrome. Descarregue-a, descompacte-a e
        carregue-a em <code>chrome://extensions</code> (Modo de programador → Carregar sem compactação).{" "}
        <strong>Se acabou de a instalar ou atualizar, recarregue esta página (F5)</strong>: o Chrome só a liga às páginas
        abertas depois disso.
      </p>
    );
  else if (ext.state === "not_paired")
    body = (
      <p className="text-sm text-amber-300">
        A extensão Fast (v{ext.version}) está instalada, mas este site ainda não está autorizado: clique no ícone dela e em
        «Autorizar este site».
      </p>
    );
  else
    body = (
      <p className="text-sm text-paper/70">
        Extensão Fast v{ext.version} pronta
        {ext.fbUserId ? ` · Facebook ligado (conta ${ext.fbUserId})` : " · sem sessão no Facebook: inicie sessão em facebook.com"}
        {isOlderVersion(ext.version, version) && <span className="text-amber-300"> · há uma versão mais recente (v{version})</span>}
      </p>
    );

  return (
    <section className="card flex flex-wrap items-center gap-3 p-4">
      <div className="min-w-0 flex-1">{body}</div>
      {ext.state !== "checking" && (
        <button type="button" className="btn-ghost" onClick={onRetry}>
          Verificar de novo
        </button>
      )}
      {download}
    </section>
  );
}
