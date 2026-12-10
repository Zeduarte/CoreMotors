"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  DEFAULT_BATCH,
  DEFAULT_FAST_FILTERS,
  EMPTY_FAST_STATE,
  FAST_KIND_LABEL,
  MAX_BATCH,
  addJoinedGroup,
  adStats,
  archiveRun,
  doneKeys,
  eligibleGroups,
  fastGroupKind,
  fastJoinCandidates,
  formatPrice,
  isFastEligible,
  nextBatch,
  nextRunNumber,
  overview,
  parseFastState,
  parsePrice,
  schedulesForExtension,
  shouldStop,
  type FastAd,
  type FastEntry,
  type FastFilters,
  type FastGroup,
  type FastJoin,
  type FastRun,
  type FastSchedule,
  type FastState,
  type FastStatus,
  type FastVehicleType,
} from "@/lib/fb-fast";
import { cleanScannedGroups, isFacebookUrl, isOlderVersion } from "@/lib/fb-shares";
import {
  JOIN_RECOMMENDED_GAP_SECONDS,
  JOIN_RECOMMENDED_PER_DAY,
  JOIN_STATUS_LABEL,
  WEEKDAY_SHORT,
  cleanFoundGroups,
  cleanKeywords,
  describeSchedule,
} from "@/lib/fb-discovery";
import { fastHello, fastJoinGroup, fastReadGroups, fastSearchGroups, fastSetSchedules, fastShare } from "@/lib/fb-fast-extension";
import { Chip, EntriesList, Meter, Modal, OverviewPanel, RunDialog, StatTile, TypeIcon, hour, typeLabel, when } from "@/components/admin/FastParts";

type ExtState =
  | { state: "checking" }
  | { state: "missing" }
  | { state: "not_paired"; version: string }
  | { state: "ready"; version: string; fbUserId: string | null };

type Job = { kind: "share" | "join" | "read"; title: string; done: number; total: number; detail: string | null; countdown: number };

type View = "anuncios" | "grupos" | "horarios";

/** Pausa entre grupos ao partilhar (segundos): o Facebook trava quem publica depressa demais. */
const SHARE_GAP_SECONDS = 10;

const FILTERS: { key: keyof FastFilters; label: string; hint: string }[] = [
  { key: "dedicated", label: "Dedicados", hint: "Grupos de carros para um carro, de motas para uma mota (e «carros e motas»)" },
  { key: "general", label: "Gerais", hint: "Compra e venda, marketplace, classificados" },
  { key: "untyped", label: "Sem tipo", hint: "O nome não diz se é de viaturas nem de vendas" },
  { key: "classic", label: "Clássicos", hint: "Clássicos, vintage, antigos" },
  { key: "parts", label: "Peças", hint: "Peças, desmanches, acessórios" },
];

const BATCH_OPTIONS = [1, 2, 3, 5, 8, 10, 15, 20, 30, MAX_BATCH];

const JOIN_CLASS: Record<FastJoin["status"], string> = {
  joined: "bg-emerald-500/15 text-emerald-300",
  requested: "bg-sky-500/15 text-sky-300",
  member: "bg-white/10 text-paper/70",
  questions: "bg-amber-500/15 text-amber-300",
  limited: "bg-rose-500/15 text-rose-300",
  failed: "bg-rose-500/15 text-rose-300",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  const h = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0");
  return `${h()}${h()}-${h()}-4${h().slice(1)}-a${h().slice(1)}-${h()}${h()}${h()}`;
}

export function FastSharesPanel({
  userId,
  extensionZip,
  extensionVersion,
  autoId,
}: {
  userId: string;
  extensionZip: string;
  extensionVersion: string;
  autoId: string | null;
}) {
  const router = useRouter();
  const storageKey = `cm-partilhas-fast:${userId}`;
  const [state, setState] = useState<FastState>(EMPTY_FAST_STATE);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [loaded, setLoaded] = useState(false);
  const [ext, setExt] = useState<ExtState>({ state: "checking" });
  const [job, setJob] = useState<Job | null>(null);
  const [view, setView] = useState<View>("anuncios");
  const [openRun, setOpenRun] = useState<FastRun | null>(null);
  const stopRef = useRef(false);
  const autoDone = useRef(false);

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

  const ready = ext.state === "ready" && !!ext.fbUserId;

  // Os horários vão para a extensão (é ela que abre a página à hora certa).
  const scheduleSig = JSON.stringify(schedulesForExtension(state.schedules));
  useEffect(() => {
    if (!loaded || ext.state !== "ready") return;
    fastSetSchedules(JSON.parse(scheduleSig)).catch(() => {
      // A extensão é antiga (sem horários) ou foi desligada: o aviso fica no cartão da extensão.
    });
  }, [scheduleSig, loaded, ext.state]);

  const ov = useMemo(() => overview(state, new Date()), [state]);
  const ad = state.ads.find((a) => a.id === state.selectedAdId) ?? null;

  // ---- Grupos ---------------------------------------------------------------

  async function readGroups(): Promise<FastGroup[] | null> {
    setJob({ kind: "read", title: "A ler os grupos da conta", done: 0, total: 0, detail: null, countdown: 0 });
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
      setJob(null);
    }
  }

  async function countdown(seconds: number, base: Omit<Job, "countdown" | "detail">) {
    for (let left = seconds; left > 0 && !stopRef.current; left--) {
      setJob({ ...base, detail: null, countdown: left });
      await sleep(1000);
    }
  }

  // ---- Partilhar ------------------------------------------------------------

  async function shareAd(adId: string) {
    const s0 = stateRef.current;
    const target = s0.ads.find((a) => a.id === adId);
    if (!target || job) return;
    stopRef.current = false;
    let groups = s0.groups;
    if (!groups.length) {
      const read = await readGroups();
      if (!read) return;
      groups = read;
    }
    try {
      let run = stateRef.current.runs[adId];
      if (!run) {
        const fresh: FastRun = {
          id: newId(),
          number: nextRunNumber(stateRef.current, adId),
          adId,
          adName: target.name,
          adUrl: target.url,
          adType: target.type,
          startedAt: new Date().toISOString(),
          endedAt: null,
          entries: [],
        };
        run = fresh;
        setState((s) => ({ ...s, runs: { ...s.runs, [adId]: fresh } }));
      }
      const batch = nextBatch(groups, target.type, target.filters, new Set(stateRef.current.excluded), run, target.batchSize);
      if (!batch.length) {
        toast.info("Já partilhou em todos os grupos que servem a este anúncio. Carregue em «Começar de novo» para recomeçar.");
        return;
      }
      const runId = run.id;
      const title = `A partilhar «${target.name}»`;
      let previous: FastStatus | null = null;
      let published = 0;
      for (let i = 0; i < batch.length; i++) {
        const g = batch[i]!;
        setJob({ kind: "share", title, done: i, total: batch.length, detail: g.name, countdown: 0 });
        let entry: FastEntry;
        let stop: boolean;
        try {
          const r = await fastShare(target.url, g.name, g.url);
          entry = { groupKey: g.key, groupName: g.name, groupUrl: g.url, status: r.status, reason: r.reason, ...(r.postUrl ? { postUrl: r.postUrl } : {}), at: new Date().toISOString() };
          stop = shouldStop(r, previous);
        } catch (e) {
          entry = { groupKey: g.key, groupName: g.name, groupUrl: g.url, status: "attention", reason: e instanceof Error ? e.message : "A extensão Fast falhou.", at: new Date().toISOString() };
          stop = true;
        }
        previous = entry.status;
        if (entry.status === "confirmed" || entry.status === "pending") published++;
        setState((s) => {
          const cur = s.runs[adId];
          return cur && cur.id === runId ? { ...s, runs: { ...s.runs, [adId]: { ...cur, entries: [...cur.entries, entry] } } } : s;
        });
        if (stop) {
          toast.error(`Parei em «${g.name}»: ${entry.reason || "o Facebook não deixou continuar."}`);
          break;
        }
        if (stopRef.current || i === batch.length - 1) continue;
        await countdown(SHARE_GAP_SECONDS, { kind: "share", title, done: i + 1, total: batch.length });
        if (stopRef.current) break;
      }
      toast.success(`Lote terminado: ${published} publicado${published === 1 ? "" : "s"}.`);
    } finally {
      setJob(null);
    }
  }

  function startOver(adId: string) {
    if (job) return;
    setState((s) => archiveRun(s, adId, new Date()));
    toast.success("Execução guardada no histórico. Pode começar de novo.");
  }

  // ---- Aderir a grupos novos -------------------------------------------------

  async function runJoins() {
    if (job) return;
    const s0 = stateRef.current;
    const keywords = cleanKeywords(s0.joinKeywords);
    if (!keywords.length) {
      toast.error("Escreva pelo menos uma palavra-chave (ex.: carros usados, motas Porto).");
      setView("grupos");
      return;
    }
    stopRef.current = false;
    const max = s0.joinMax;
    let tried = 0;
    let joined = 0;
    const title = "A aderir a grupos novos";
    try {
      outer: for (const kw of keywords) {
        if (stopRef.current || tried >= max) break;
        setJob({ kind: "join", title, done: tried, total: max, detail: `a pesquisar «${kw}»`, countdown: 0 });
        let found;
        try {
          found = cleanFoundGroups((await fastSearchGroups(kw, 60)).groups);
        } catch (e) {
          toast.error(e instanceof Error ? e.message : `A pesquisa «${kw}» falhou.`);
          continue;
        }
        const candidates = fastJoinCandidates(found, kw, stateRef.current.joins, stateRef.current.groups);
        for (const g of candidates) {
          if (stopRef.current || tried >= max) break outer;
          if (tried > 0) {
            await countdown(JOIN_RECOMMENDED_GAP_SECONDS, { kind: "join", title, done: tried, total: max });
            if (stopRef.current) break outer;
          }
          setJob({ kind: "join", title, done: tried, total: max, detail: g.name, countdown: 0 });
          let r;
          try {
            r = await fastJoinGroup(kw, g.key);
          } catch (e) {
            r = { status: "failed" as const, reason: e instanceof Error ? e.message : "Falhou.", stop: true };
          }
          tried++;
          if (r.status === "joined" || r.status === "requested") joined++;
          const join: FastJoin = { key: g.key, name: g.name, url: g.url, query: kw, status: r.status, reason: r.reason, at: new Date().toISOString() };
          setState((s) => ({ ...s, joins: [join, ...s.joins].slice(0, 1000), groups: addJoinedGroup(s.groups, join) }));
          if (r.stop || r.status === "limited") {
            toast.error(`Parei: ${r.reason || "o Facebook não deixou continuar."}`);
            break outer;
          }
        }
      }
      toast.success(tried ? `Adesões: ${joined} de ${tried} tentativas.` : "Não encontrei grupos novos com essas palavras-chave.");
    } finally {
      setJob(null);
    }
  }

  // ---- Horários: correr o que a extensão pediu (?auto=<id>) ------------------

  useEffect(() => {
    if (!autoId || autoDone.current || !loaded || !ready) return;
    autoDone.current = true;
    const item = stateRef.current.schedules.find((x) => x.id === autoId);
    router.replace("/admin/partilhas/fast");
    if (!item || !item.enabled) return;
    setState((s) => ({ ...s, schedules: s.schedules.map((x) => (x.id === item.id ? { ...x, lastRunAt: new Date().toISOString() } : x)) }));
    toast.info(`Horário: ${item.kind === "join" ? "procurar e aderir a grupos" : "partilhar"} (${describeSchedule(item.weekdays, item.at)}).`);
    if (item.kind === "join") void runJoins();
    else if (item.adId) {
      setState((s) => ({ ...s, selectedAdId: item.adId }));
      void shareAd(item.adId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoId, loaded, ready]);

  if (!loaded) return <p className="text-sm text-paper/50">A carregar…</p>;

  const busy = !!job;

  return (
    <div className="space-y-6">
      <ExtensionBar ext={ext} zip={extensionZip} version={extensionVersion} onRetry={() => void checkExtension()} />

      {job && <JobBar job={job} onStop={() => (stopRef.current = true)} />}

      <OverviewPanel data={ov} />

      <nav aria-label="Fast" className="flex w-fit gap-1 rounded-full border border-white/10 p-1">
        {(
          [
            ["anuncios", `Anúncios (${state.ads.length})`],
            ["grupos", `Grupos (${state.groups.length})`],
            ["horarios", `Horários (${state.schedules.length})`],
          ] as const
        ).map(([v, label]) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => setView(v)}
            className={`rounded-full px-4 py-1.5 text-sm transition-colors ${view === v ? "bg-accent text-ink" : "text-paper/60 hover:text-paper"}`}
          >
            {label}
          </button>
        ))}
      </nav>

      {view === "anuncios" && (
        <AdsView
          state={state}
          setState={setState}
          ad={ad}
          busy={busy}
          ready={ready}
          onShare={(id) => void shareAd(id)}
          onStartOver={startOver}
          onOpenRun={setOpenRun}
        />
      )}
      {view === "grupos" && (
        <GroupsView state={state} setState={setState} ad={ad} busy={busy} ready={ready} onRead={() => void readGroups()} onJoin={() => void runJoins()} />
      )}
      {view === "horarios" && <SchedulesView state={state} setState={setState} extReady={ext.state === "ready"} />}

      {openRun && <RunDialog run={openRun} onClose={() => setOpenRun(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Anúncios (um separador por anúncio)
// ---------------------------------------------------------------------------

type SetState = React.Dispatch<React.SetStateAction<FastState>>;

function AdsView({
  state,
  setState,
  ad,
  busy,
  ready,
  onShare,
  onStartOver,
  onOpenRun,
}: {
  state: FastState;
  setState: SetState;
  ad: FastAd | null;
  busy: boolean;
  ready: boolean;
  onShare: (adId: string) => void;
  onStartOver: (adId: string) => void;
  onOpenRun: (r: FastRun) => void;
}) {
  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Anúncios" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {state.ads.map((a) => {
          const active = a.id === state.selectedAdId;
          const st = adStats(state, a);
          return (
            <button
              key={a.id}
              role="tab"
              type="button"
              aria-selected={active}
              disabled={busy && !active}
              onClick={() => setState((s) => ({ ...s, selectedAdId: a.id }))}
              className={`flex shrink-0 items-center gap-2 rounded-2xl border px-3.5 py-2 text-left transition-colors disabled:opacity-50 ${
                active ? "border-accent/60 bg-accent/10 text-paper" : "border-white/10 text-paper/60 hover:border-white/20 hover:text-paper"
              }`}
            >
              <TypeIcon type={a.type} />
              <span className="max-w-[12rem] truncate text-sm font-medium">{a.name}</span>
              <span className="rounded-full bg-white/10 px-1.5 text-xs tabular-nums" title="Grupos onde já foi publicado">
                {st.reached}
              </span>
            </button>
          );
        })}
        <button
          role="tab"
          type="button"
          aria-selected={state.selectedAdId === null}
          disabled={busy}
          onClick={() => setState((s) => ({ ...s, selectedAdId: null }))}
          className={`shrink-0 rounded-2xl border border-dashed px-3.5 py-2 text-sm transition-colors disabled:opacity-50 ${
            state.selectedAdId === null ? "border-accent/60 text-accent" : "border-white/15 text-paper/60 hover:text-paper"
          }`}
        >
          + Novo anúncio
        </button>
      </div>

      {ad ? (
        <AdTab key={ad.id} state={state} setState={setState} ad={ad} busy={busy} ready={ready} onShare={onShare} onStartOver={onStartOver} onOpenRun={onOpenRun} />
      ) : (
        <NewAdForm setState={setState} />
      )}
    </div>
  );
}

function NewAdForm({ setState }: { setState: SetState }) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [type, setType] = useState<FastVehicleType>("car");

  function save(e: React.FormEvent) {
    e.preventDefault();
    const link = url.trim();
    if (!isFacebookUrl(link)) {
      toast.error("O link tem de ser de um anúncio do Facebook (https://www.facebook.com/…).");
      return;
    }
    const ad: FastAd = {
      id: newId(),
      url: link,
      name: name.trim().slice(0, 200),
      price: parsePrice(price),
      type,
      createdAt: new Date().toISOString(),
      filters: DEFAULT_FAST_FILTERS,
      batchSize: DEFAULT_BATCH,
    };
    setState((s) => ({ ...s, ads: [...s.ads, ad], selectedAdId: ad.id }));
    toast.success("Anúncio guardado. Já pode partilhar.");
  }

  return (
    <form onSubmit={save} className="card mx-auto max-w-2xl space-y-4 p-6">
      <div>
        <h2 className="text-lg font-semibold text-paper">Novo anúncio</h2>
        <p className="mt-1 text-sm text-paper/50">Cole o link do anúncio no Facebook, dê-lhe um nome e o valor. Cada anúncio fica com o seu separador.</p>
      </div>
      <label className="block text-sm">
        <span className="field-label">Link do anúncio</span>
        <input className="field mt-1" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.facebook.com/…" inputMode="url" required />
      </label>
      <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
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
              className={`flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm ${type === t ? "bg-accent text-ink" : "text-paper/60 hover:text-paper"}`}
            >
              <TypeIcon type={t} />
              {typeLabel(t)}
            </button>
          ))}
        </div>
        <button type="submit" className="btn-primary ml-auto">
          Guardar
        </button>
      </div>
    </form>
  );
}

function AdTab({
  state,
  setState,
  ad,
  busy,
  ready,
  onShare,
  onStartOver,
  onOpenRun,
}: {
  state: FastState;
  setState: SetState;
  ad: FastAd;
  busy: boolean;
  ready: boolean;
  onShare: (adId: string) => void;
  onStartOver: (adId: string) => void;
  onOpenRun: (r: FastRun) => void;
}) {
  const run = state.runs[ad.id] ?? null;
  const st = adStats(state, ad);
  const excluded = useMemo(() => new Set(state.excluded), [state.excluded]);
  const done = doneKeys(run);
  const eligible = eligibleGroups(state.groups, ad.type, ad.filters, excluded);
  const remaining = eligible.filter((g) => !done.has(g.key)).length;
  const history = state.history.filter((r) => r.adId === ad.id);
  const nextCount = state.groups.length ? Math.min(ad.batchSize, remaining) : ad.batchSize;

  const update = (patch: Partial<FastAd>) => setState((s) => ({ ...s, ads: s.ads.map((a) => (a.id === ad.id ? { ...a, ...patch } : a)) }));

  function remove() {
    if (busy) return;
    if (!window.confirm(`Apagar o anúncio «${ad.name}»? O histórico dele fica.`)) return;
    setState((s) => {
      const archived = archiveRun(s, ad.id, new Date());
      const ads = s.ads.filter((a) => a.id !== ad.id);
      return { ...archived, ads, selectedAdId: ads[0]?.id ?? null, schedules: s.schedules.filter((x) => x.adId !== ad.id) };
    });
  }

  return (
    <div className="space-y-4">
      {/* Cabeçalho e análise do anúncio */}
      <section className="card space-y-4 p-5">
        <div className="flex flex-wrap items-start gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-2xl bg-accent/15 text-accent">
            <TypeIcon type={ad.type} className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-xl font-semibold text-paper">{ad.name}</h2>
            <p className="text-sm text-paper/50">
              {typeLabel(ad.type)}
              {ad.price !== null ? ` · ${formatPrice(ad.price)}` : ""} ·{" "}
              <a href={ad.url} target="_blank" rel="noreferrer" className="underline hover:text-paper">
                abrir anúncio
              </a>
            </p>
          </div>
          <button type="button" className="text-xs text-paper/40 hover:text-rose-300" onClick={remove} disabled={busy}>
            Apagar anúncio
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatTile label="Publicadas" value={st.published} hint={st.pending ? `${st.pending} para aprovação` : undefined} />
          <StatTile label="Grupos alcançados" value={st.reached} hint={`de ${st.eligible} que servem`} />
          <StatTile label="Não submetidas" value={st.failed} />
          <StatTile label="Execuções" value={st.runs} />
        </div>
        <div className="space-y-1">
          <div className="flex justify-between text-xs text-paper/50">
            <span>Cobertura dos grupos que servem a este anúncio</span>
            <span className="tabular-nums">{st.eligible ? Math.round((Math.min(st.reached, st.eligible) / st.eligible) * 100) : 0}%</span>
          </div>
          <Meter value={st.eligible ? st.reached / st.eligible : 0} label="Cobertura" />
        </div>
      </section>

      {/* Partilhar */}
      <section className="card space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="space-y-2">
            <p className="field-label">Onde publicar</p>
            <div className="flex flex-wrap gap-2">
              {FILTERS.map((f) => (
                <Chip key={f.key} title={f.hint} disabled={busy} checked={ad.filters[f.key]} onChange={(v) => update({ filters: { ...ad.filters, [f.key]: v } })}>
                  {f.label}
                </Chip>
              ))}
            </div>
          </div>
          <label className="space-y-2 text-sm">
            <span className="field-label block">Grupos de cada vez</span>
            <select className="field h-10 !w-28" value={ad.batchSize} disabled={busy} onChange={(e) => update({ batchSize: Number(e.target.value) })}>
              {BATCH_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-xs text-paper/40">
          {ad.type === "car" ? "Um carro nunca vai para grupos de motas." : "Uma mota nunca vai para grupos de carros."}{" "}
          {state.groups.length
            ? `${eligible.length} grupos servem a este anúncio · ${remaining} por partilhar nesta execução.`
            : "Os grupos da sua conta são lidos ao partilhar pela primeira vez."}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-primary min-w-[11rem]"
            disabled={busy || !ready || (state.groups.length > 0 && remaining === 0)}
            onClick={() => onShare(ad.id)}
          >
            Partilhar em {nextCount} grupo{nextCount === 1 ? "" : "s"}
          </button>
          <button type="button" className="btn-ghost" disabled={busy || !run} onClick={() => onStartOver(ad.id)}>
            Começar de novo
          </button>
          {!ready && <span className="text-xs text-amber-300">Ligue a extensão Fast e o Facebook (em cima) para partilhar.</span>}
        </div>
      </section>

      {/* Execução em curso */}
      <section className="card space-y-3 p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-semibold text-paper">{run ? `Execução ${run.number} — em curso` : "Execução em curso"}</h3>
          {run && <span className="text-xs text-paper/50">iniciada {when(run.startedAt)}</span>}
        </div>
        {run && run.entries.length ? (
          <EntriesList entries={run.entries} />
        ) : (
          <p className="text-sm text-paper/50">Ainda nada partilhado nesta execução.</p>
        )}
      </section>

      {/* Histórico deste anúncio */}
      <section className="space-y-3">
        <h3 className="font-semibold text-paper">Histórico deste anúncio</h3>
        {history.length ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {history.map((r) => {
              const ok = r.entries.filter((e) => e.status === "confirmed" || e.status === "pending").length;
              return (
                <button key={r.id} type="button" className="card p-4 text-left transition-colors hover:border-accent/50" onClick={() => onOpenRun(r)}>
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="font-medium text-paper">Execução {r.number}</span>
                    <span className="text-xs tabular-nums text-paper/50">
                      {ok}/{r.entries.length}
                    </span>
                  </span>
                  <span className="block text-sm text-paper/60">no dia {when(r.startedAt)}</span>
                  <span className="mt-3 block">
                    <Meter value={r.entries.length ? ok / r.entries.length : 0} label="Publicadas" />
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-sm text-paper/50">As execuções terminadas com «Começar de novo» aparecem aqui.</p>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Grupos: a lista da conta e procurar/aderir a grupos novos
// ---------------------------------------------------------------------------

function GroupsView({
  state,
  setState,
  ad,
  busy,
  ready,
  onRead,
  onJoin,
}: {
  state: FastState;
  setState: SetState;
  ad: FastAd | null;
  busy: boolean;
  ready: boolean;
  onRead: () => void;
  onJoin: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [showJoins, setShowJoins] = useState(false);
  const excluded = new Set(state.excluded);
  const now = Date.now();
  const joins24 = state.joins.filter((j) => (j.status === "joined" || j.status === "requested") && now - new Date(j.at).getTime() < 86_400_000).length;
  const q = filter.trim().toLowerCase();
  const list = q ? state.groups.filter((g) => g.name.toLowerCase().includes(q)) : state.groups;
  const kinds = new Map<string, number>();
  for (const g of state.groups) {
    const k = FAST_KIND_LABEL[fastGroupKind(g.name)];
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
      {/* Procurar e aderir */}
      <section className="card h-fit space-y-4 p-5">
        <div>
          <h2 className="text-lg font-semibold text-paper">Procurar e aderir a grupos</h2>
          <p className="mt-1 text-sm text-paper/50">
            Escreva palavras-chave; a extensão pesquisa no Facebook e carrega em «Aderir» nos grupos com essas palavras no nome
            (nunca nos de outros artigos). Os grupos onde entrar passam a receber partilhas.
          </p>
        </div>
        <label className="block text-sm">
          <span className="field-label">Palavras-chave (separadas por vírgulas)</span>
          <input
            className="field mt-1"
            value={state.joinKeywords}
            disabled={busy}
            onChange={(e) => setState((s) => ({ ...s, joinKeywords: e.target.value }))}
            placeholder="carros usados, stand automóveis, motas Porto"
          />
        </label>
        <label className="flex items-center gap-3 text-sm text-paper/70">
          No máximo
          <input
            type="number"
            min={1}
            max={50}
            className="field h-10 !w-20"
            value={state.joinMax}
            disabled={busy}
            onChange={(e) => setState((s) => ({ ...s, joinMax: Math.max(1, Math.min(50, Math.floor(Number(e.target.value) || 1))) }))}
          />
          grupos de cada vez
        </label>
        <p className={`text-xs ${joins24 >= JOIN_RECOMMENDED_PER_DAY ? "text-amber-300" : "text-paper/40"}`}>
          Hoje (24 h): {joins24} adesões. Recomendado até {JOIN_RECOMMENDED_PER_DAY} por dia, com {JOIN_RECOMMENDED_GAP_SECONDS} s entre cada uma, para
          o Facebook não bloquear a conta.
        </p>
        <button type="button" className="btn-primary" disabled={busy || !ready || !cleanKeywords(state.joinKeywords).length} onClick={onJoin}>
          Procurar e aderir
        </button>
        {state.joins.length > 0 && (
          <div>
            <button type="button" className="text-sm text-paper/60 underline hover:text-paper" onClick={() => setShowJoins(true)}>
              Ver adesões ({state.joins.length})
            </button>
          </div>
        )}
      </section>

      {/* Os grupos da conta */}
      <section className="card space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex-1 text-lg font-semibold text-paper">Grupos da conta ({state.groups.length})</h2>
          <button type="button" className="btn-ghost" disabled={busy || !ready} onClick={onRead}>
            Ler grupos do Facebook
          </button>
        </div>
        {state.groupsReadAt && <p className="text-xs text-paper/40">Lidos em {when(state.groupsReadAt)}</p>}
        {kinds.size > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {[...kinds.entries()].map(([k, n]) => (
              <span key={k} className="rounded-full bg-white/5 px-2.5 py-0.5 text-xs text-paper/60">
                {k} · {n}
              </span>
            ))}
          </div>
        )}
        {state.groups.length ? (
          <>
            <input className="field" placeholder="Procurar na lista…" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <ul className="max-h-[30rem] divide-y divide-white/5 overflow-y-auto">
              {list.map((g) => {
                const kind = fastGroupKind(g.name);
                const off = excluded.has(g.key);
                const fits = ad ? isFastEligible(kind, ad.type, ad.filters) : null;
                return (
                  <li key={g.key} className="flex items-center gap-3 py-2 text-sm">
                    <span className={`min-w-0 flex-1 truncate ${off || fits === false ? "text-paper/35 line-through decoration-white/20" : "text-paper"}`}>{g.name}</span>
                    <span className="rounded-full bg-white/5 px-2 py-0.5 text-xs text-paper/60">{FAST_KIND_LABEL[kind]}</span>
                    <button
                      type="button"
                      className="w-14 text-right text-xs text-paper/50 underline hover:text-paper"
                      onClick={() =>
                        setState((s) => ({ ...s, excluded: s.excluded.includes(g.key) ? s.excluded.filter((k) => k !== g.key) : [...s.excluded, g.key] }))
                      }
                    >
                      {off ? "Incluir" : "Excluir"}
                    </button>
                  </li>
                );
              })}
            </ul>
            {ad && <p className="text-xs text-paper/40">Riscados: não servem a «{ad.name}» (pelos filtros do anúncio) ou foram excluídos.</p>}
          </>
        ) : (
          <p className="text-sm text-paper/50">Ainda não leu os grupos. Carregue em «Ler grupos do Facebook» (ou partilhe: são lidos na primeira vez).</p>
        )}
      </section>

      {showJoins && (
        <Modal title="Adesões" subtitle="Os grupos a que a extensão pediu para aderir, do mais recente para o mais antigo." onClose={() => setShowJoins(false)}>
          <ul className="divide-y divide-white/5">
            {state.joins.map((j, i) => (
              <li key={`${j.key}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                <a href={j.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-paper hover:underline">
                  {j.name}
                </a>
                <span className="text-xs text-paper/40">«{j.query}»</span>
                <span className={`rounded-full px-2 py-0.5 text-xs ${JOIN_CLASS[j.status]}`} title={j.reason}>
                  {JOIN_STATUS_LABEL[j.status]}
                </span>
                <span className="text-xs tabular-nums text-paper/40">{hour(j.at)}</span>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Horários
// ---------------------------------------------------------------------------

function SchedulesView({ state, setState, extReady }: { state: FastState; setState: SetState; extReady: boolean }) {
  const [kind, setKind] = useState<FastSchedule["kind"]>(state.ads.length ? "share" : "join");
  const [adId, setAdId] = useState(state.ads[0]?.id ?? "");
  const [at, setAt] = useState("21:00");
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);

  function add(e: React.FormEvent) {
    e.preventDefault();
    if (!days.length) return void toast.error("Escolha pelo menos um dia.");
    if (kind === "share" && !adId) return void toast.error("Escolha o anúncio.");
    if (kind === "join" && !cleanKeywords(state.joinKeywords).length)
      return void toast.error("Primeiro escreva as palavras-chave em Grupos → Procurar e aderir.");
    const item: FastSchedule = { id: newId(), kind, adId: kind === "share" ? adId : null, at, weekdays: [...days].sort(), enabled: true, lastRunAt: null };
    setState((s) => ({ ...s, schedules: [...s.schedules, item] }));
    toast.success("Horário criado.");
  }

  const order = [1, 2, 3, 4, 5, 6, 0];
  const adName = (id: string | null) => state.ads.find((a) => a.id === id)?.name ?? "anúncio apagado";

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
      <form onSubmit={add} className="card h-fit space-y-4 p-5">
        <div>
          <h2 className="text-lg font-semibold text-paper">Novo horário</h2>
          <p className="mt-1 text-sm text-paper/50">
            À hora marcada a extensão abre esta página e faz o trabalho sozinha. O Chrome tem de estar aberto (se estiver fechado,
            corre quando abrir, até 2 horas depois).
          </p>
        </div>
        <div role="radiogroup" aria-label="O que fazer" className="flex w-fit gap-1 rounded-full border border-white/10 p-1">
          {(
            [
              ["share", "Partilhar anúncio"],
              ["join", "Procurar e aderir"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => setKind(k)}
              className={`rounded-full px-4 py-1.5 text-sm ${kind === k ? "bg-accent text-ink" : "text-paper/60 hover:text-paper"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {kind === "share" ? (
          <label className="block text-sm">
            <span className="field-label">Anúncio</span>
            <select className="field mt-1" value={adId} onChange={(e) => setAdId(e.target.value)}>
              {!state.ads.length && <option value="">Sem anúncios</option>}
              {state.ads.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} — {a.batchSize} grupos de cada vez
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="text-sm text-paper/60">
            Palavras-chave: <span className="text-paper">{cleanKeywords(state.joinKeywords).join(", ") || "nenhuma (defina em Grupos)"}</span> · até{" "}
            {state.joinMax} grupos
          </p>
        )}
        <label className="flex items-center gap-3 text-sm text-paper/70">
          Hora
          <input type="time" className="field h-10 !w-32" value={at} onChange={(e) => setAt(e.target.value)} required />
        </label>
        <div className="flex flex-wrap gap-1.5">
          {order.map((d) => (
            <Chip key={d} checked={days.includes(d)} onChange={(v) => setDays((cur) => (v ? [...cur, d] : cur.filter((x) => x !== d)))}>
              {WEEKDAY_SHORT[d]}
            </Chip>
          ))}
        </div>
        <button type="submit" className="btn-primary">
          Criar horário
        </button>
      </form>

      <section className="card space-y-3 p-5">
        <h2 className="text-lg font-semibold text-paper">Horários ({state.schedules.length})</h2>
        {!extReady && state.schedules.length > 0 && (
          <p className="text-xs text-amber-300">A extensão Fast não está ligada: os horários só correm com ela instalada e autorizada.</p>
        )}
        {state.schedules.length ? (
          <ul className="divide-y divide-white/5">
            {state.schedules.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className={`text-sm font-medium ${x.enabled ? "text-paper" : "text-paper/40"}`}>
                    {x.kind === "share" ? `Partilhar «${adName(x.adId)}»` : "Procurar e aderir a grupos"}
                  </p>
                  <p className="text-xs text-paper/50">
                    {describeSchedule(x.weekdays, x.at)}
                    {x.lastRunAt ? ` · última vez ${when(x.lastRunAt)}` : ""}
                  </p>
                </div>
                <Chip checked={x.enabled} onChange={(v) => setState((s) => ({ ...s, schedules: s.schedules.map((y) => (y.id === x.id ? { ...y, enabled: v } : y)) }))}>
                  {x.enabled ? "Ligado" : "Desligado"}
                </Chip>
                <button
                  type="button"
                  className="text-xs text-paper/40 hover:text-rose-300"
                  onClick={() => setState((s) => ({ ...s, schedules: s.schedules.filter((y) => y.id !== x.id) }))}
                >
                  Apagar
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-paper/50">Sem horários. Crie um ao lado: por exemplo, partilhar um anúncio todos os dias às 21:00.</p>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Extensão e trabalho em curso
// ---------------------------------------------------------------------------

function JobBar({ job, onStop }: { job: Job; onStop: () => void }) {
  return (
    <section aria-live="polite" className="card sticky top-3 z-30 space-y-2 border-accent/40 p-4 shadow-xl">
      <div className="flex flex-wrap items-center gap-3">
        <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-accent" aria-hidden />
        <p className="min-w-0 flex-1 text-sm text-paper">
          <span className="font-medium">{job.title}</span>
          {job.total > 0 && <span className="text-paper/60"> · {job.done} de {job.total}</span>}
          {job.detail && <span className="text-paper/60"> · {job.detail}</span>}
          {job.countdown > 0 && <span className="text-paper/60"> · próximo dentro de {job.countdown} s</span>}
        </p>
        {job.kind !== "read" && (
          <button type="button" className="btn-ghost" onClick={onStop}>
            Parar
          </button>
        )}
      </div>
      {job.total > 0 && <Meter value={job.done / job.total} label="Progresso" />}
      <p className="text-xs text-paper/40">Deixe esta página aberta. A janela do Facebook abre à parte; não mexa nela.</p>
    </section>
  );
}

function ExtensionBar({ ext, zip, version, onRetry }: { ext: ExtState; zip: string; version: string; onRetry: () => void }) {
  let dot = "bg-paper/30";
  let body: React.ReactNode;
  if (ext.state === "checking") body = "A procurar a extensão Fast…";
  else if (ext.state === "missing") {
    dot = "bg-rose-400";
    body = (
      <>
        A extensão <strong>CoreMotors Partilhas Fast</strong> não está neste Chrome. Descarregue-a, descompacte-a e carregue-a em{" "}
        <code>chrome://extensions</code> (Modo de programador → Carregar sem compactação).{" "}
        <strong>Se acabou de a instalar ou atualizar, recarregue esta página (F5).</strong>
      </>
    );
  } else if (ext.state === "not_paired") {
    dot = "bg-amber-400";
    body = `Extensão Fast v${ext.version} instalada, mas este site não está autorizado: clique no ícone dela e em «Autorizar este site».`;
  } else {
    dot = ext.fbUserId ? "bg-emerald-400" : "bg-amber-400";
    body = (
      <>
        Extensão Fast v{ext.version} pronta
        {ext.fbUserId ? ` · Facebook ligado (conta ${ext.fbUserId})` : " · sem sessão no Facebook: inicie sessão em facebook.com"}
        {isOlderVersion(ext.version, version) && <span className="text-amber-300"> · atualize para a v{version} (descarregue e carregue em ↻)</span>}
      </>
    );
  }
  const ok = ext.state === "ready" && !isOlderVersion(ext.version, version);
  return (
    <section className="card flex flex-wrap items-center gap-3 px-4 py-3">
      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dot}`} aria-hidden />
      <p className="min-w-0 flex-1 text-sm text-paper/70">{body}</p>
      {ext.state !== "checking" && !ok && (
        <button type="button" className="btn-ghost" onClick={onRetry}>
          Verificar de novo
        </button>
      )}
      <a href={zip} download className={ok ? "text-xs text-paper/50 underline hover:text-paper" : "btn-ghost"}>
        Descarregar extensão (v{version})
      </a>
    </section>
  );
}
