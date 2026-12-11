"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  DEFAULT_BATCH,
  DEFAULT_FAST_FILTERS,
  EMPTY_FAST_STATE,
  FAST_KIND_LABEL,
  FAST_STATUS_LABEL,
  MAX_BATCH,
  accountOf,
  addJoinedGroup,
  adStats,
  archiveRun,
  deleteHistoryRun,
  cycleFinished,
  doneKeys,
  effectiveKind,
  eligibleGroups,
  fastGroupKind,
  fastJoinCandidates,
  formatPrice,
  isFastEligible,
  lastResultByGroup,
  mergePickerGroups,
  nextBatch,
  nextRunNumber,
  overview,
  parseFastState,
  parsePrice,
  schedulesForExtension,
  shouldStop,
  updateAccount,
  type FastAccount,
  type FastAd,
  type FastEntry,
  type FastFilters,
  type FastGroupKind,
  type FastJoin,
  type FastRun,
  type FastSchedule,
  type FastState,
  type FastStatus,
  type FastVehicleType,
} from "@/lib/fb-fast";
import { isFacebookUrl, isOlderVersion } from "@/lib/fb-shares";
import {
  JOIN_RECOMMENDED_GAP_SECONDS,
  JOIN_RECOMMENDED_PER_DAY,
  JOIN_STATUS_LABEL,
  WEEKDAY_SHORT,
  cleanFoundGroups,
  cleanKeywords,
  describeSchedule,
} from "@/lib/fb-discovery";
import {
  fastHello,
  fastJoinGroup,
  fastReadPicker,
  fastSearchGroups,
  fastSetSchedules,
  fastShare,
} from "@/lib/fb-fast-extension";
import {
  Chip,
  EntriesList,
  Meter,
  Modal,
  OverviewPanel,
  RunDialog,
  STATUS_CLASS,
  StatTile,
  TypeIcon,
  hour,
  typeLabel,
  when,
} from "@/components/admin/FastParts";

type ExtState =
  | { state: "checking" }
  | { state: "missing" }
  | { state: "not_paired"; version: string }
  | { state: "ready"; version: string; fbUserId: string | null };

type Job = {
  kind: "share" | "join" | "read";
  title: string;
  done: number;
  total: number;
  detail: string | null;
  countdown: number;
};

type View = "anuncios" | "grupos" | "horarios";

/** Pausa entre grupos ao partilhar (segundos): o Facebook trava quem publica depressa demais. */
const SHARE_GAP_SECONDS = 10;

/** A lista de grupos da conta é relida (para juntar grupos novos) se tiver mais do que isto. */
const REFRESH_AFTER_MS = 12 * 3600_000;

const FILTERS: { key: keyof FastFilters; label: string; hint: string }[] = [
  {
    key: "dedicated",
    label: "Dedicados",
    hint: "Grupos de carros para um carro, de motas para uma mota (e «carros e motas»)",
  },
  {
    key: "general",
    label: "Gerais",
    hint: "Compra e venda, marketplace, classificados",
  },
  {
    key: "untyped",
    label: "Sem tipo",
    hint: "O nome não diz se é de viaturas nem de vendas",
  },
  { key: "classic", label: "Clássicos", hint: "Clássicos, vintage, antigos" },
  { key: "parts", label: "Peças", hint: "Peças, desmanches, acessórios" },
];

const KIND_OPTIONS: FastGroupKind[] = [
  "car",
  "moto",
  "both",
  "general",
  "untyped",
  "classic",
  "parts",
  "other",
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
  if (typeof crypto !== "undefined" && "randomUUID" in crypto)
    return crypto.randomUUID();
  const h = () =>
    Math.floor(Math.random() * 0x10000)
      .toString(16)
      .padStart(4, "0");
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
      setExt(
        h.paired
          ? { state: "ready", version: h.version, fbUserId: h.fbUserId }
          : { state: "not_paired", version: h.version },
      );
      if (h.paired && h.fbUserId)
        setState((s) =>
          s.lastFbUserId === h.fbUserId
            ? s
            : { ...s, lastFbUserId: h.fbUserId },
        );
    } catch {
      setExt({ state: "missing" });
    }
  }, []);

  useEffect(() => {
    void checkExtension();
  }, [checkExtension]);

  const ready = ext.state === "ready" && !!ext.fbUserId;
  // A conta do Facebook ligada agora (ou a última vista, para mostrar os grupos dela).
  const fbId =
    ext.state === "ready" && ext.fbUserId ? ext.fbUserId : state.lastFbUserId;
  const account = accountOf(state, fbId);

  // Os horários vão para a extensão (é ela que abre a página à hora certa).
  const scheduleSig = JSON.stringify(schedulesForExtension(state.schedules));
  useEffect(() => {
    if (!loaded || ext.state !== "ready") return;
    fastSetSchedules(JSON.parse(scheduleSig)).catch(() => {
      // A extensão é antiga (sem horários) ou foi desligada: o aviso fica no cartão da extensão.
    });
  }, [scheduleSig, loaded, ext.state]);

  const ov = useMemo(
    () => overview(state, account, new Date()),
    [state, account],
  );
  const ad = state.ads.find((a) => a.id === state.selectedAdId) ?? null;

  /** Confirma a conta do Facebook ligada agora (pode ter mudado desde que a página abriu). */
  async function currentFbId(): Promise<string | null> {
    try {
      const h = await fastHello();
      if (!h.paired || !h.fbUserId) return null;
      setExt({ state: "ready", version: h.version, fbUserId: h.fbUserId });
      setState((s) =>
        s.lastFbUserId === h.fbUserId ? s : { ...s, lastFbUserId: h.fbUserId },
      );
      return h.fbUserId;
    } catch {
      return null;
    }
  }

  // ---- Grupos: a lista da janela «Partilhar num grupo» ----------------------

  /** Lê a janela de partilha do anúncio e junta os grupos novos à conta (sem mudar a ordem). */
  async function refreshGroups(
    adUrl: string,
    quiet = false,
  ): Promise<FastAccount | null> {
    setJob({
      kind: "read",
      title: "A ler a lista de grupos da janela de partilha",
      done: 0,
      total: 0,
      detail: null,
      countdown: 0,
    });
    try {
      const r = await fastReadPicker(adUrl);
      const readAt = new Date().toISOString();
      const cur = accountOf(stateRef.current, r.fbUserId);
      const m = mergePickerGroups(cur.groups, r.groups, new Date());
      setState((s) => ({
        ...updateAccount(s, r.fbUserId, (a) => ({
          ...a,
          groups: mergePickerGroups(a.groups, r.groups, new Date()).groups,
          readAt,
        })),
        lastFbUserId: r.fbUserId,
      }));
      if (!quiet || m.added)
        toast.success(
          m.added
            ? `${m.added} grupo${m.added === 1 ? "" : "s"} novo${m.added === 1 ? "" : "s"} na lista.`
            : "A lista já estava completa.",
        );
      return { ...cur, id: r.fbUserId, groups: m.groups, readAt };
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Não consegui ler a lista de grupos.",
      );
      return null;
    } finally {
      setJob(null);
    }
  }

  async function countdown(
    seconds: number,
    base: Omit<Job, "countdown" | "detail">,
  ) {
    for (let left = seconds; left > 0 && !stopRef.current; left--) {
      setJob({ ...base, detail: null, countdown: left });
      await sleep(1000);
    }
  }

  // ---- Partilhar ------------------------------------------------------------

  /**
   * Partilha o anúncio nos grupos seguintes da lista da conta, um a um, a partir
   * do último já submetido nesta execução. `wrap` (horários): quando a lista
   * acabou, fecha a execução e recomeça do início.
   */
  async function shareAd(
    adId: string,
    opts: { limit?: number; wrap?: boolean } = {},
  ) {
    const target = stateRef.current.ads.find((a) => a.id === adId);
    if (!target || job) return;
    const fb = await currentFbId();
    if (!fb) {
      toast.error(
        "A extensão Fast ou o Facebook não estão ligados neste Chrome.",
      );
      return;
    }
    stopRef.current = false;

    // A lista da conta: lida da janela de partilha na primeira vez (e de 12 em 12 horas, para juntar grupos novos).
    let acc = accountOf(stateRef.current, fb);
    if (
      !acc.groups.length ||
      !acc.readAt ||
      Date.now() - new Date(acc.readAt).getTime() > REFRESH_AFTER_MS
    ) {
      const read = await refreshGroups(target.url, acc.groups.length > 0);
      if (!read) return;
      acc = read;
    }
    if (stopRef.current) return;

    try {
      let run = stateRef.current.runs[adId];
      if (run && run.fbUserId && run.fbUserId !== fb && run.entries.length) {
        toast.error(
          `Esta execução foi feita com outra conta do Facebook (${run.fbUserId}). Carregue em «Nova execução» para começar com esta.`,
        );
        return;
      }
      if (run && opts.wrap && cycleFinished(acc, target, run)) {
        setState((s) => archiveRun(s, adId, new Date()));
        await sleep(0);
        run = undefined;
        toast.info(
          "Todos os grupos já tinham este anúncio: comecei uma execução nova, do início da lista.",
        );
      }
      if (!run) {
        const fresh: FastRun = {
          id: newId(),
          number: nextRunNumber(stateRef.current, adId),
          adId,
          adName: target.name,
          adUrl: target.url,
          adType: target.type,
          fbUserId: fb,
          startedAt: new Date().toISOString(),
          endedAt: null,
          entries: [],
        };
        run = fresh;
        setState((s) => ({ ...s, runs: { ...s.runs, [adId]: fresh } }));
      } else if (!run.fbUserId) {
        const fixed = { ...run, fbUserId: fb };
        run = fixed;
        setState((s) => ({ ...s, runs: { ...s.runs, [adId]: fixed } }));
      }

      const batch = nextBatch(
        acc.groups,
        target.type,
        target.filters,
        new Set(acc.excluded),
        run,
        opts.limit ?? target.batchSize,
      );
      if (!batch.length) {
        toast.info(
          "Chegou ao fim da lista de grupos para este anúncio. Carregue em «Nova execução» para recomeçar do início.",
        );
        return;
      }
      const runId = run.id;
      const title = `A partilhar «${target.name}»`;
      let previous: FastStatus | null = null;
      let published = 0;
      for (let i = 0; i < batch.length; i++) {
        const g = batch[i]!;
        setJob({
          kind: "share",
          title,
          done: i,
          total: batch.length,
          detail: g.name,
          countdown: 0,
        });
        let entry: FastEntry;
        let stop: boolean;
        try {
          const r = await fastShare(target.url, g.name, g.url);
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
        if (entry.status === "confirmed" || entry.status === "pending")
          published++;
        setState((s) => {
          const cur = s.runs[adId];
          return cur && cur.id === runId
            ? {
                ...s,
                runs: {
                  ...s.runs,
                  [adId]: { ...cur, entries: [...cur.entries, entry] },
                },
              }
            : s;
        });
        if (stop) {
          toast.error(
            `Parei em «${g.name}»: ${entry.reason || "o Facebook não deixou continuar."}`,
          );
          break;
        }
        if (stopRef.current || i === batch.length - 1) continue;
        await countdown(SHARE_GAP_SECONDS, {
          kind: "share",
          title,
          done: i + 1,
          total: batch.length,
        });
        if (stopRef.current) break;
      }
      toast.success(
        `Lote terminado: ${published} publicado${published === 1 ? "" : "s"}.`,
      );
    } finally {
      setJob(null);
    }
  }

  function deleteRun(run: FastRun) {
    if (job) return;
    if (
      !window.confirm(
        `Apagar a Execução ${run.number} de «${run.adName}» (${run.entries.length} grupos) do histórico? Não dá para desfazer.`,
      )
    )
      return;
    setState((s) => deleteHistoryRun(s, run.id));
    setOpenRun((cur) => (cur?.id === run.id ? null : cur));
    toast.success(`Execução ${run.number} apagada do histórico.`);
  }

  function startOver(adId: string) {
    if (job) return;
    setState((s) => archiveRun(s, adId, new Date()));
    toast.success(
      "Execução guardada no histórico. A próxima começa do início da lista.",
    );
  }

  // ---- Aderir a grupos novos -------------------------------------------------

  async function runJoins(limit?: number) {
    if (job) return;
    const fb = await currentFbId();
    if (!fb) {
      toast.error(
        "A extensão Fast ou o Facebook não estão ligados neste Chrome.",
      );
      return;
    }
    const s0 = stateRef.current;
    const keywords = cleanKeywords(s0.joinKeywords);
    if (!keywords.length) {
      toast.error(
        "Escreva pelo menos uma palavra-chave (ex.: carros usados, motas Porto).",
      );
      setView("grupos");
      return;
    }
    stopRef.current = false;
    const max = limit ?? s0.joinMax;
    let tried = 0;
    let joined = 0;
    const title = "A aderir a grupos novos";
    try {
      outer: for (const kw of keywords) {
        if (stopRef.current || tried >= max) break;
        setJob({
          kind: "join",
          title,
          done: tried,
          total: max,
          detail: `a pesquisar «${kw}»`,
          countdown: 0,
        });
        let found;
        try {
          found = cleanFoundGroups((await fastSearchGroups(kw, 60)).groups);
        } catch (e) {
          toast.error(
            e instanceof Error ? e.message : `A pesquisa «${kw}» falhou.`,
          );
          continue;
        }
        // Nunca tenta grupos que já estão na lista desta conta.
        const candidates = fastJoinCandidates(
          found,
          kw,
          stateRef.current.joins,
          accountOf(stateRef.current, fb).groups,
        );
        for (const g of candidates) {
          if (stopRef.current || tried >= max) break outer;
          if (tried > 0) {
            await countdown(JOIN_RECOMMENDED_GAP_SECONDS, {
              kind: "join",
              title,
              done: tried,
              total: max,
            });
            if (stopRef.current) break outer;
          }
          setJob({
            kind: "join",
            title,
            done: tried,
            total: max,
            detail: g.name,
            countdown: 0,
          });
          let r;
          try {
            r = await fastJoinGroup(kw, g.key);
          } catch (e) {
            r = {
              status: "failed" as const,
              reason: e instanceof Error ? e.message : "Falhou.",
              stop: true,
            };
          }
          tried++;
          if (r.status === "joined" || r.status === "requested") joined++;
          const join: FastJoin = {
            key: g.key,
            name: g.name,
            url: g.url,
            query: kw,
            status: r.status,
            reason: r.reason,
            at: new Date().toISOString(),
          };
          setState((s) =>
            updateAccount(
              { ...s, joins: [join, ...s.joins].slice(0, 1000) },
              fb,
              (a) => ({ ...a, groups: addJoinedGroup(a.groups, join) }),
            ),
          );
          if (r.stop || r.status === "limited") {
            toast.error(
              `Parei: ${r.reason || "o Facebook não deixou continuar."}`,
            );
            break outer;
          }
        }
      }
      toast.success(
        tried
          ? `Adesões: ${joined} de ${tried} tentativas.`
          : "Não encontrei grupos novos com essas palavras-chave.",
      );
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
    setState((s) => ({
      ...s,
      schedules: s.schedules.map((x) =>
        x.id === item.id ? { ...x, lastRunAt: new Date().toISOString() } : x,
      ),
    }));
    toast.info(
      `Horário: ${item.kind === "join" ? "procurar e aderir a grupos" : "partilhar"} (${describeSchedule(item.weekdays, item.at)}, ${item.limit} grupos).`,
    );
    if (item.kind === "join") void runJoins(item.limit);
    else if (item.adId) {
      setState((s) => ({ ...s, selectedAdId: item.adId }));
      void shareAd(item.adId, { limit: item.limit, wrap: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoId, loaded, ready]);

  if (!loaded) return <p className="text-sm text-paper/50">A carregar…</p>;

  const busy = !!job;

  return (
    <div className="space-y-6">
      <ExtensionBar
        ext={ext}
        zip={extensionZip}
        version={extensionVersion}
        onRetry={() => void checkExtension()}
      />

      {job && <JobBar job={job} onStop={() => (stopRef.current = true)} />}

      <OverviewPanel data={ov} />

      <nav
        aria-label="Fast"
        className="flex w-fit gap-1 rounded-full border border-white/10 p-1"
      >
        {(
          [
            ["anuncios", `Anúncios (${state.ads.length})`],
            ["grupos", `Grupos (${account.groups.length})`],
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
          account={account}
          ad={ad}
          busy={busy}
          ready={ready}
          onShare={(id) => void shareAd(id)}
          onStartOver={startOver}
          onOpenRun={setOpenRun}
          onDeleteRun={deleteRun}
        />
      )}
      {view === "grupos" && (
        <GroupsView
          state={state}
          setState={setState}
          account={account}
          fbId={fbId}
          ad={ad}
          busy={busy}
          ready={ready}
          onRefresh={() => {
            const a = ad ?? state.ads[0];
            if (!a)
              toast.error(
                "Guarde primeiro um anúncio: a lista é lida na janela «Partilhar» de um anúncio.",
              );
            else void refreshGroups(a.url);
          }}
          onJoin={() => void runJoins()}
        />
      )}
      {view === "horarios" && (
        <SchedulesView
          state={state}
          setState={setState}
          extReady={ext.state === "ready"}
        />
      )}

      {openRun && (
        <RunDialog
          run={openRun}
          onClose={() => setOpenRun(null)}
          onDelete={
            !busy && state.history.some((r) => r.id === openRun.id)
              ? () => deleteRun(openRun)
              : undefined
          }
        />
      )}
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
  account,
  ad,
  busy,
  ready,
  onShare,
  onStartOver,
  onOpenRun,
  onDeleteRun,
}: {
  state: FastState;
  setState: SetState;
  account: FastAccount;
  ad: FastAd | null;
  busy: boolean;
  ready: boolean;
  onShare: (adId: string) => void;
  onStartOver: (adId: string) => void;
  onOpenRun: (r: FastRun) => void;
  onDeleteRun: (r: FastRun) => void;
}) {
  return (
    <div className="space-y-4">
      <div
        role="tablist"
        aria-label="Anúncios"
        className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1"
      >
        {state.ads.map((a) => {
          const active = a.id === state.selectedAdId;
          const st = adStats(state, a, account);
          return (
            <button
              key={a.id}
              role="tab"
              type="button"
              aria-selected={active}
              disabled={busy && !active}
              onClick={() => setState((s) => ({ ...s, selectedAdId: a.id }))}
              className={`flex shrink-0 items-center gap-2 rounded-2xl border px-3.5 py-2 text-left transition-colors disabled:opacity-50 ${
                active
                  ? "border-accent/60 bg-accent/10 text-paper"
                  : "border-white/10 text-paper/60 hover:border-white/20 hover:text-paper"
              }`}
            >
              <TypeIcon type={a.type} />
              <span className="max-w-[12rem] truncate text-sm font-medium">
                {a.name}
              </span>
              <span
                className="rounded-full bg-white/10 px-1.5 text-xs tabular-nums"
                title="Grupos onde já foi publicado"
              >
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
            state.selectedAdId === null
              ? "border-accent/60 text-accent"
              : "border-white/15 text-paper/60 hover:text-paper"
          }`}
        >
          + Novo anúncio
        </button>
      </div>

      {ad ? (
        <AdTab
          key={ad.id}
          state={state}
          setState={setState}
          account={account}
          ad={ad}
          busy={busy}
          ready={ready}
          onShare={onShare}
          onStartOver={onStartOver}
          onOpenRun={onOpenRun}
          onDeleteRun={onDeleteRun}
        />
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
      toast.error(
        "O link tem de ser de um anúncio do Facebook (https://www.facebook.com/…).",
      );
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
        <p className="mt-1 text-sm text-paper/50">
          Cole o link do anúncio no Facebook, dê-lhe um nome e o valor. Cada
          anúncio fica com o seu separador.
        </p>
      </div>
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
      <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
        <label className="block text-sm">
          <span className="field-label">Nome</span>
          <input
            className="field mt-1"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="BMW 320d 2019"
            required
          />
        </label>
        <label className="block text-sm">
          <span className="field-label">Valor (€)</span>
          <input
            className="field mt-1"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            inputMode="numeric"
            placeholder="18 500"
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div
          role="radiogroup"
          aria-label="Tipo"
          className="flex gap-1 rounded-full border border-white/10 p-1"
        >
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
  account,
  ad,
  busy,
  ready,
  onShare,
  onStartOver,
  onOpenRun,
  onDeleteRun,
}: {
  state: FastState;
  setState: SetState;
  account: FastAccount;
  ad: FastAd;
  busy: boolean;
  ready: boolean;
  onShare: (adId: string) => void;
  onStartOver: (adId: string) => void;
  onOpenRun: (r: FastRun) => void;
  onDeleteRun: (r: FastRun) => void;
}) {
  const run = state.runs[ad.id] ?? null;
  const st = adStats(state, ad, account);
  const excluded = useMemo(() => new Set(account.excluded), [account.excluded]);
  const done = doneKeys(run);
  const eligible = eligibleGroups(
    account.groups,
    ad.type,
    ad.filters,
    excluded,
  );
  const remaining = eligible.filter((g) => !done.has(g.key)).length;
  const upcoming = nextBatch(
    account.groups,
    ad.type,
    ad.filters,
    excluded,
    run,
    ad.batchSize,
  );
  const history = state.history.filter((r) => r.adId === ad.id);
  const hasList = account.groups.length > 0;
  const started = !!run && run.entries.length > 0;
  const finished = hasList && eligible.length > 0 && remaining === 0;
  const nextCount = hasList ? upcoming.length : ad.batchSize;

  const update = (patch: Partial<FastAd>) =>
    setState((s) => ({
      ...s,
      ads: s.ads.map((a) => (a.id === ad.id ? { ...a, ...patch } : a)),
    }));

  function remove() {
    if (busy) return;
    if (
      !window.confirm(`Apagar o anúncio «${ad.name}»? O histórico dele fica.`)
    )
      return;
    setState((s) => {
      const archived = archiveRun(s, ad.id, new Date());
      const ads = s.ads.filter((a) => a.id !== ad.id);
      return {
        ...archived,
        ads,
        selectedAdId: ads[0]?.id ?? null,
        schedules: s.schedules.filter((x) => x.adId !== ad.id),
      };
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
            <h2 className="truncate text-xl font-semibold text-paper">
              {ad.name}
            </h2>
            <p className="text-sm text-paper/50">
              {typeLabel(ad.type)}
              {ad.price !== null ? ` · ${formatPrice(ad.price)}` : ""} ·{" "}
              <a
                href={ad.url}
                target="_blank"
                rel="noreferrer"
                className="underline hover:text-paper"
              >
                abrir anúncio
              </a>
            </p>
          </div>
          <button
            type="button"
            className="text-xs text-paper/40 hover:text-rose-300"
            onClick={remove}
            disabled={busy}
          >
            Apagar anúncio
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatTile
            label="Publicadas"
            value={st.published}
            hint={st.pending ? `${st.pending} para aprovação` : undefined}
          />
          <StatTile
            label="Grupos alcançados"
            value={st.reached}
            hint={`de ${st.eligible} que servem`}
          />
          <StatTile label="Com erro" value={st.failed} />
          <StatTile label="Execuções" value={st.runs} />
        </div>
        <div className="space-y-1">
          <div className="flex justify-between text-xs text-paper/50">
            <span>Cobertura dos grupos que servem a este anúncio</span>
            <span className="tabular-nums">
              {st.eligible
                ? Math.round(
                    (Math.min(st.reached, st.eligible) / st.eligible) * 100,
                  )
                : 0}
              %
            </span>
          </div>
          <Meter
            value={st.eligible ? st.reached / st.eligible : 0}
            label="Cobertura"
          />
        </div>
      </section>

      {/* Partilhar */}
      <section className="card space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="space-y-2">
            <p className="field-label">Onde publicar</p>
            <div className="flex flex-wrap gap-2">
              {FILTERS.map((f) => (
                <Chip
                  key={f.key}
                  title={f.hint}
                  disabled={busy}
                  checked={ad.filters[f.key]}
                  onChange={(v) =>
                    update({ filters: { ...ad.filters, [f.key]: v } })
                  }
                >
                  {f.label}
                </Chip>
              ))}
            </div>
          </div>
          <label className="space-y-2 text-sm">
            <span className="field-label block">Grupos de cada vez</span>
            <select
              className="field h-10 !w-28"
              value={ad.batchSize}
              disabled={busy}
              onChange={(e) => update({ batchSize: Number(e.target.value) })}
            >
              {BATCH_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* O que vai acontecer a seguir */}
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
          {!hasList ? (
            <p className="text-sm text-paper/60">
              Na primeira partilha a extensão abre o anúncio → Partilhar → Grupo
              e guarda a lista de grupos dessa janela (desta conta do Facebook),
              pela ordem. Depois partilha um a um, por essa ordem.
            </p>
          ) : finished ? (
            <p className="text-sm text-paper/60">
              Esta execução já passou por todos os {eligible.length} grupos que
              servem a este anúncio. Carregue em «Nova execução» para recomeçar
              do início da lista.
            </p>
          ) : (
            <>
              <p className="text-sm text-paper/60">
                {started
                  ? `Continua depois de «${run!.entries[run!.entries.length - 1]!.groupName}»`
                  : "Começa do início da lista"}{" "}
                · {remaining} de {eligible.length} grupos por partilhar nesta
                execução. A seguir:
              </p>
              <ol className="mt-2 space-y-1 text-sm">
                {upcoming.map((g, i) => (
                  <li key={g.key} className="flex items-center gap-2">
                    <span className="w-5 text-right text-xs tabular-nums text-paper/40">
                      {i + 1}.
                    </span>
                    <span className="truncate text-paper">{g.name}</span>
                    <span className="rounded-full bg-white/5 px-2 py-0.5 text-xs text-paper/50">
                      {FAST_KIND_LABEL[effectiveKind(g)]}
                    </span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-primary min-w-[11rem]"
            disabled={busy || !ready || finished}
            onClick={() => onShare(ad.id)}
          >
            {started
              ? `Continuar (${nextCount})`
              : `Partilhar em ${nextCount} grupo${nextCount === 1 ? "" : "s"}`}
          </button>
          <button
            type="button"
            className="btn-ghost"
            disabled={busy || !run}
            onClick={() => onStartOver(ad.id)}
          >
            Nova execução
          </button>
          {!ready && (
            <span className="text-xs text-amber-300">
              Ligue a extensão Fast e o Facebook (em cima) para partilhar.
            </span>
          )}
        </div>
        <p className="text-xs text-paper/40">
          {ad.type === "car"
            ? "Um carro nunca vai para grupos de motas."
            : "Uma mota nunca vai para grupos de carros."}{" "}
          Os grupos que não servem são saltados; a categoria de cada grupo pode
          ser mudada em Grupos.
        </p>
      </section>

      {/* Execução em curso */}
      <section className="card space-y-3 p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-semibold text-paper">
            {run ? `Execução ${run.number} — em curso` : "Execução em curso"}
          </h3>
          {run && (
            <span className="text-xs text-paper/50">
              iniciada {when(run.startedAt)}
            </span>
          )}
        </div>
        {run && run.entries.length ? (
          <EntriesList entries={run.entries} />
        ) : (
          <p className="text-sm text-paper/50">
            Ainda nada partilhado nesta execução.
          </p>
        )}
      </section>

      {/* Histórico deste anúncio */}
      <section className="space-y-3">
        <h3 className="font-semibold text-paper">Histórico deste anúncio</h3>
        {history.length ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {history.map((r) => {
              const ok = r.entries.filter(
                (e) => e.status === "confirmed" || e.status === "pending",
              ).length;
              return (
                <div key={r.id} className="group relative">
                  <button
                    type="button"
                    className="card w-full p-4 pr-10 text-left transition-colors hover:border-accent/50"
                    onClick={() => onOpenRun(r)}
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="font-medium text-paper">
                        Execução {r.number}
                      </span>
                      <span className="text-xs tabular-nums text-paper/50">
                        {ok}/{r.entries.length}
                      </span>
                    </span>
                    <span className="block text-sm text-paper/60">
                      no dia {when(r.startedAt)}
                    </span>
                    <span className="mt-3 block">
                      <Meter
                        value={r.entries.length ? ok / r.entries.length : 0}
                        label="Publicadas"
                      />
                    </span>
                  </button>
                  {!busy && (
                    <button
                      type="button"
                      title="Apagar esta execução do histórico"
                      aria-label={`Apagar Execução ${r.number}`}
                      className="absolute right-2 top-2 rounded-md px-2 py-1 text-paper/30 opacity-60 transition hover:bg-red-500/15 hover:text-red-300 group-hover:opacity-100"
                      onClick={() => onDeleteRun(r)}
                    >
                      ✕
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-sm text-paper/50">
            As execuções terminadas com «Nova execução» aparecem aqui.
          </p>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Grupos: a lista da conta (pela ordem da janela de partilha) e aderir a novos
// ---------------------------------------------------------------------------

function GroupsView({
  state,
  setState,
  account,
  fbId,
  ad,
  busy,
  ready,
  onRefresh,
  onJoin,
}: {
  state: FastState;
  setState: SetState;
  account: FastAccount;
  fbId: string | null;
  ad: FastAd | null;
  busy: boolean;
  ready: boolean;
  onRefresh: () => void;
  onJoin: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [showJoins, setShowJoins] = useState(false);
  const excluded = new Set(account.excluded);
  const now = Date.now();
  const joins24 = state.joins.filter(
    (j) =>
      (j.status === "joined" || j.status === "requested") &&
      now - new Date(j.at).getTime() < 86_400_000,
  ).length;
  const q = filter.trim().toLowerCase();
  const indexed = account.groups.map((g, i) => ({ g, n: i + 1 }));
  const list = q
    ? indexed.filter(({ g }) => g.name.toLowerCase().includes(q))
    : indexed;
  const last = ad
    ? lastResultByGroup(state, ad.id)
    : new Map<string, FastEntry>();
  const kinds = new Map<string, number>();
  for (const g of account.groups) {
    const k = FAST_KIND_LABEL[effectiveKind(g)];
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }
  const setGroup = (key: string, patch: { kind?: FastGroupKind | null }) =>
    fbId &&
    setState((s) =>
      updateAccount(s, fbId, (a) => ({
        ...a,
        groups: a.groups.map((g) => (g.key === key ? { ...g, ...patch } : g)),
      })),
    );
  const toggleExcluded = (key: string) =>
    fbId &&
    setState((s) =>
      updateAccount(s, fbId, (a) => ({
        ...a,
        excluded: a.excluded.includes(key)
          ? a.excluded.filter((k) => k !== key)
          : [...a.excluded, key],
      })),
    );

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      {/* Os grupos da conta */}
      <section className="card space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex-1">
            <h2 className="text-lg font-semibold text-paper">
              Grupos da conta ({account.groups.length})
            </h2>
            <p className="text-xs text-paper/45">
              {fbId
                ? `Conta do Facebook ${fbId}`
                : "Ligue a extensão Fast para ver a conta"}
              {account.readAt
                ? ` · lista atualizada ${when(account.readAt)}`
                : ""}
            </p>
          </div>
          <button
            type="button"
            className="btn-ghost"
            disabled={busy || !ready || !state.ads.length}
            onClick={onRefresh}
            title="Lê a janela «Partilhar num grupo» e junta os grupos novos ao fim da lista"
          >
            Juntar grupos novos
          </button>
        </div>
        <p className="text-xs text-paper/45">
          A lista é a da janela «Partilhar → Grupo» do Facebook (só grupos onde
          esta conta pode partilhar), pela ordem em que apareceram. É esta a
          ordem das partilhas. A categoria vem do nome; mude-a se estiver
          errada.
        </p>
        {kinds.size > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {[...kinds.entries()].map(([k, n]) => (
              <span
                key={k}
                className="rounded-full bg-white/5 px-2.5 py-0.5 text-xs text-paper/60"
              >
                {k} · {n}
              </span>
            ))}
          </div>
        )}
        {account.groups.length ? (
          <>
            <input
              className="field"
              placeholder="Procurar na lista…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <ul className="max-h-[34rem] divide-y divide-white/5 overflow-y-auto">
              {list.map(({ g, n }) => {
                const kind = effectiveKind(g);
                const off = excluded.has(g.key);
                const fits = ad
                  ? isFastEligible(kind, ad.type, ad.filters)
                  : null;
                const res = last.get(g.key);
                return (
                  <li
                    key={g.key}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
                  >
                    <span className="w-7 text-right text-xs tabular-nums text-paper/40">
                      {n}.
                    </span>
                    <span
                      className={`min-w-0 flex-1 truncate ${off || fits === false ? "text-paper/35 line-through decoration-white/20" : "text-paper"}`}
                    >
                      {g.url ? (
                        <a
                          href={g.url}
                          target="_blank"
                          rel="noreferrer"
                          className="hover:underline"
                        >
                          {g.name}
                        </a>
                      ) : (
                        g.name
                      )}
                      {g.privacy === "private" && (
                        <span className="ml-1.5 text-xs text-paper/40">
                          privado
                        </span>
                      )}
                    </span>
                    {res &&
                      (res.postUrl ? (
                        <a
                          href={res.postUrl}
                          target="_blank"
                          rel="noreferrer"
                          className={`rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[res.status]}`}
                          title={res.reason}
                        >
                          {FAST_STATUS_LABEL[res.status]} ↗
                        </a>
                      ) : (
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[res.status]}`}
                          title={res.reason}
                        >
                          {FAST_STATUS_LABEL[res.status]}
                        </span>
                      ))}
                    <select
                      aria-label={`Categoria de ${g.name}`}
                      className="field h-8 !w-36 !py-0 text-xs"
                      value={g.kind ?? ""}
                      onChange={(e) =>
                        setGroup(g.key, {
                          kind: (e.target.value ||
                            null) as FastGroupKind | null,
                        })
                      }
                    >
                      <option value="">
                        Auto: {FAST_KIND_LABEL[fastGroupKind(g.name)]}
                      </option>
                      {KIND_OPTIONS.map((k) => (
                        <option key={k} value={k}>
                          {FAST_KIND_LABEL[k]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="w-14 text-right text-xs text-paper/50 underline hover:text-paper"
                      onClick={() => toggleExcluded(g.key)}
                    >
                      {off ? "Incluir" : "Excluir"}
                    </button>
                  </li>
                );
              })}
            </ul>
            {ad && (
              <p className="text-xs text-paper/40">
                Riscados: não servem a «{ad.name}» (pela categoria e pelos
                filtros do anúncio) ou foram excluídos.
              </p>
            )}
          </>
        ) : (
          <p className="text-sm text-paper/50">
            Ainda sem grupos desta conta. São guardados sozinhos na primeira
            partilha (ou carregue em «Juntar grupos novos»).
          </p>
        )}
      </section>

      {/* Procurar e aderir */}
      <section className="card h-fit space-y-4 p-5">
        <div>
          <h2 className="text-lg font-semibold text-paper">
            Procurar e aderir a grupos
          </h2>
          <p className="mt-1 text-sm text-paper/50">
            A extensão pesquisa no Facebook pelas palavras-chave e carrega em
            «Aderir» nos grupos com essas palavras no nome. Nunca tenta os que
            já estão na lista desta conta nem os de outros artigos. Os grupos
            onde entrar vão para o fim da lista.
          </p>
        </div>
        <label className="block text-sm">
          <span className="field-label">
            Palavras-chave (separadas por vírgulas)
          </span>
          <input
            className="field mt-1"
            value={state.joinKeywords}
            disabled={busy}
            onChange={(e) =>
              setState((s) => ({ ...s, joinKeywords: e.target.value }))
            }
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
            onChange={(e) =>
              setState((s) => ({
                ...s,
                joinMax: Math.max(
                  1,
                  Math.min(50, Math.floor(Number(e.target.value) || 1)),
                ),
              }))
            }
          />
          grupos de cada vez
        </label>
        <p
          className={`text-xs ${joins24 >= JOIN_RECOMMENDED_PER_DAY ? "text-amber-300" : "text-paper/40"}`}
        >
          Hoje (24 h): {joins24} adesões. Recomendado até{" "}
          {JOIN_RECOMMENDED_PER_DAY} por dia, com {JOIN_RECOMMENDED_GAP_SECONDS}{" "}
          s entre cada uma, para o Facebook não bloquear a conta.
        </p>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || !ready || !cleanKeywords(state.joinKeywords).length}
          onClick={onJoin}
        >
          Procurar e aderir
        </button>
        {state.joins.length > 0 && (
          <div>
            <button
              type="button"
              className="text-sm text-paper/60 underline hover:text-paper"
              onClick={() => setShowJoins(true)}
            >
              Ver adesões ({state.joins.length})
            </button>
          </div>
        )}
      </section>

      {showJoins && (
        <Modal
          title="Adesões"
          subtitle="Os grupos a que a extensão pediu para aderir, do mais recente para o mais antigo."
          onClose={() => setShowJoins(false)}
        >
          <ul className="divide-y divide-white/5">
            {state.joins.map((j, i) => (
              <li
                key={`${j.key}-${i}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
              >
                <a
                  href={j.url}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 flex-1 truncate text-paper hover:underline"
                >
                  {j.name}
                </a>
                <span className="text-xs text-paper/40">«{j.query}»</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs ${JOIN_CLASS[j.status]}`}
                  title={j.reason}
                >
                  {JOIN_STATUS_LABEL[j.status]}
                </span>
                <span className="text-xs tabular-nums text-paper/40">
                  {hour(j.at)}
                </span>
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

function SchedulesView({
  state,
  setState,
  extReady,
}: {
  state: FastState;
  setState: SetState;
  extReady: boolean;
}) {
  const [kind, setKind] = useState<FastSchedule["kind"]>(
    state.ads.length ? "share" : "join",
  );
  const [adId, setAdId] = useState(state.ads[0]?.id ?? "");
  const [at, setAt] = useState("12:00");
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [limit, setLimit] = useState(DEFAULT_BATCH);

  function add(e: React.FormEvent) {
    e.preventDefault();
    if (!days.length) return void toast.error("Escolha pelo menos um dia.");
    if (kind === "share" && !adId)
      return void toast.error("Escolha o anúncio.");
    if (kind === "join" && !cleanKeywords(state.joinKeywords).length)
      return void toast.error(
        "Primeiro escreva as palavras-chave em Grupos → Procurar e aderir.",
      );
    const item: FastSchedule = {
      id: newId(),
      kind,
      adId: kind === "share" ? adId : null,
      at,
      weekdays: [...days].sort(),
      enabled: true,
      lastRunAt: null,
      limit: Math.max(1, Math.min(MAX_BATCH, Math.floor(limit) || 1)),
    };
    setState((s) => ({
      ...s,
      schedules: [...s.schedules, item].sort((a, b) =>
        a.at.localeCompare(b.at),
      ),
    }));
    toast.success("Horário criado.");
  }

  const order = [1, 2, 3, 4, 5, 6, 0];
  const adName = (id: string | null) =>
    state.ads.find((a) => a.id === id)?.name ?? "anúncio apagado";

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
      <form onSubmit={add} className="card h-fit space-y-4 p-5">
        <div>
          <h2 className="text-lg font-semibold text-paper">Novo horário</h2>
          <p className="mt-1 text-sm text-paper/50">
            À hora marcada a extensão abre esta página e faz o trabalho sozinha.
            Cada horário continua onde o anterior parou (nunca repete grupos);
            quando a lista acaba, o seguinte recomeça do início. O Chrome tem de
            estar aberto.
          </p>
        </div>
        <div
          role="radiogroup"
          aria-label="O que fazer"
          className="flex w-fit gap-1 rounded-full border border-white/10 p-1"
        >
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
            <select
              className="field mt-1"
              value={adId}
              onChange={(e) => setAdId(e.target.value)}
            >
              {!state.ads.length && <option value="">Sem anúncios</option>}
              {state.ads.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="text-sm text-paper/60">
            Palavras-chave:{" "}
            <span className="text-paper">
              {cleanKeywords(state.joinKeywords).join(", ") ||
                "nenhuma (defina em Grupos)"}
            </span>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-3 text-sm text-paper/70">
            Hora
            <input
              type="time"
              className="field h-10 !w-32"
              value={at}
              onChange={(e) => setAt(e.target.value)}
              required
            />
          </label>
          <label className="flex items-center gap-3 text-sm text-paper/70">
            {kind === "share" ? "Grupos" : "Adesões"}
            <input
              type="number"
              min={1}
              max={MAX_BATCH}
              className="field h-10 !w-20"
              value={limit}
              onChange={(e) =>
                setLimit(
                  Math.max(
                    1,
                    Math.min(
                      MAX_BATCH,
                      Math.floor(Number(e.target.value) || 1),
                    ),
                  ),
                )
              }
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {order.map((d) => (
            <Chip
              key={d}
              checked={days.includes(d)}
              onChange={(v) =>
                setDays((cur) => (v ? [...cur, d] : cur.filter((x) => x !== d)))
              }
            >
              {WEEKDAY_SHORT[d]}
            </Chip>
          ))}
        </div>
        <button type="submit" className="btn-primary">
          Criar horário
        </button>
      </form>

      <section className="card space-y-3 p-5">
        <h2 className="text-lg font-semibold text-paper">
          Horários ({state.schedules.length})
        </h2>
        {!extReady && state.schedules.length > 0 && (
          <p className="text-xs text-amber-300">
            A extensão Fast não está ligada: os horários só correm com ela
            instalada e autorizada.
          </p>
        )}
        {state.schedules.length ? (
          <ul className="divide-y divide-white/5">
            {state.schedules.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-3 py-3">
                <span className="w-14 text-lg font-semibold tabular-nums text-paper">
                  {x.at}
                </span>
                <div className="min-w-0 flex-1">
                  <p
                    className={`text-sm font-medium ${x.enabled ? "text-paper" : "text-paper/40"}`}
                  >
                    {x.kind === "share"
                      ? `Partilhar «${adName(x.adId)}» em ${x.limit} grupos`
                      : `Aderir a até ${x.limit} grupos`}
                  </p>
                  <p className="text-xs text-paper/50">
                    {describeSchedule(x.weekdays, x.at)}
                    {x.lastRunAt ? ` · última vez ${when(x.lastRunAt)}` : ""}
                  </p>
                </div>
                <Chip
                  checked={x.enabled}
                  onChange={(v) =>
                    setState((s) => ({
                      ...s,
                      schedules: s.schedules.map((y) =>
                        y.id === x.id ? { ...y, enabled: v } : y,
                      ),
                    }))
                  }
                >
                  {x.enabled ? "Ligado" : "Desligado"}
                </Chip>
                <button
                  type="button"
                  className="text-xs text-paper/40 hover:text-rose-300"
                  onClick={() =>
                    setState((s) => ({
                      ...s,
                      schedules: s.schedules.filter((y) => y.id !== x.id),
                    }))
                  }
                >
                  Apagar
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-paper/50">
            Sem horários. Ex.: «BMW» 5 grupos às 12:00 e mais 5 às 12:10 — o
            segundo faz os 5 seguintes.
          </p>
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
    <section
      aria-live="polite"
      className="card sticky top-3 z-30 space-y-2 border-accent/40 p-4 shadow-xl"
    >
      <div className="flex flex-wrap items-center gap-3">
        <span
          className="h-2.5 w-2.5 animate-pulse rounded-full bg-accent"
          aria-hidden
        />
        <p className="min-w-0 flex-1 text-sm text-paper">
          <span className="font-medium">{job.title}</span>
          {job.total > 0 && (
            <span className="text-paper/60">
              {" "}
              · {job.done} de {job.total}
            </span>
          )}
          {job.detail && <span className="text-paper/60"> · {job.detail}</span>}
          {job.countdown > 0 && (
            <span className="text-paper/60">
              {" "}
              · próximo dentro de {job.countdown} s
            </span>
          )}
        </p>
        {job.kind !== "read" && (
          <button type="button" className="btn-ghost" onClick={onStop}>
            Parar
          </button>
        )}
      </div>
      {job.total > 0 && (
        <Meter value={job.done / job.total} label="Progresso" />
      )}
      <p className="text-xs text-paper/40">
        Deixe esta página aberta. A janela do Facebook abre à parte; não mexa
        nela.
      </p>
    </section>
  );
}

function ExtensionBar({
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
  let dot = "bg-paper/30";
  let body: React.ReactNode;
  if (ext.state === "checking") body = "A procurar a extensão Fast…";
  else if (ext.state === "missing") {
    dot = "bg-rose-400";
    body = (
      <>
        A extensão <strong>CoreMotors Partilhas Fast</strong> não está neste
        Chrome. Descarregue-a, descompacte-a e carregue-a em{" "}
        <code>chrome://extensions</code> (Modo de programador → Carregar sem
        compactação).{" "}
        <strong>
          Se acabou de a instalar ou atualizar, recarregue esta página (F5).
        </strong>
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
        {ext.fbUserId
          ? ` · Facebook ligado (conta ${ext.fbUserId})`
          : " · sem sessão no Facebook: inicie sessão em facebook.com"}
        {isOlderVersion(ext.version, version) && (
          <span className="text-amber-300">
            {" "}
            · atualize para a v{version} (descarregue e carregue em ↻)
          </span>
        )}
      </>
    );
  }
  const ok = ext.state === "ready" && !isOlderVersion(ext.version, version);
  return (
    <section className="card flex flex-wrap items-center gap-3 px-4 py-3">
      <span
        className={`h-2.5 w-2.5 shrink-0 rounded-full ${dot}`}
        aria-hidden
      />
      <p className="min-w-0 flex-1 text-sm text-paper/70">{body}</p>
      {ext.state !== "checking" && !ok && (
        <button type="button" className="btn-ghost" onClick={onRetry}>
          Verificar de novo
        </button>
      )}
      <a
        href={zip}
        download
        className={
          ok ? "text-xs text-paper/50 underline hover:text-paper" : "btn-ghost"
        }
      >
        Descarregar extensão (v{version})
      </a>
    </section>
  );
}
