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
  bindProfile,
  profileOf,
  profileWithFb,
  removeProfile,
  updateProfile,
  scopeToProfile,
  adStats,
  archiveRun,
  deleteHistoryRun,
  cycleFinished,
  doneKeys,
  effectiveKind,
  eligibleGroups,
  fastGroupKind,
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
  type FastProfile,
  type FastRun,
  type FastSchedule,
  type FastState,
  type FastStatus,
  type FastVehicleType,
} from "@/lib/fb-fast";
import { isFacebookUrl, isOlderVersion } from "@/lib/fb-shares";
import { createBrowserClient } from "@supabase/ssr";
import {
  EMPTY_ROWS,
  FastDbError,
  activeWorker,
  applyOps,
  claimAccount,
  claimSchedule,
  diffRows,
  loadRows,
  prepareImport,
  releaseAccount,
  rowsFromState,
  stateFromRows,
  type FastPrefs,
  type FastRows,
  type FastWorker,
} from "@/lib/fb-fast-db";
import {
  beatRemote,
  cancelRemote,
  claimRemote,
  finishRemote,
  loadRemote,
  pingRemote,
  registerDevice,
  remoteNotice,
  remoteResult,
  sendRemote,
  type RemoteData,
  type RemoteNotice,
} from "@/lib/fb-fast-remote";
import {
  JOIN_DONE,
  JOIN_RECOMMENDED_PER_DAY,
  JOIN_STATUS_LABEL,
  WEEKDAY_SHORT,
  cleanKeywords,
  describeSchedule,
} from "@/lib/fb-discovery";
import {
  fastAutoDone,
  fastForgetLogin,
  fastHello,
  fastSaveLogin,
  fastSwitchAccount,
  fastJoinFirst,
  fastReadPicker,
  fastSetRemote,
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
  | {
      state: "ready";
      version: string;
      fbUserId: string | null;
      logins: string[];
      sessions: string[];
    };

type Job = {
  kind: "share" | "join" | "read" | "login";
  title: string;
  done: number;
  total: number;
  detail: string | null;
  countdown: number;
};

type View = "anuncios" | "grupos" | "horarios";

type ShareOptions = {
  limit?: number;
  wrap?: boolean;
  /** Antes de cada grupo (um pedido remoto vê aqui se foi cancelado). */
  beforeGroup?: () => Promise<void>;
};
type ShareCount = { published: number; tried: number };

/** De quanto em quanto tempo o painel vê o que os outros perfis do Chrome fizeram. */
const POLL_MS = 8000;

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

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

/** O cliente Supabase do browser, sem os tipos gerados (as tabelas fb_fast_* são novas). */
function createSupabase() {
  return createBrowserClient(SUPABASE_URL, SUPABASE_KEY);
}

/** Telemóvel ou tablet: não dá para instalar lá a extensão. */
function isHandheld(): boolean {
  const { userAgent, maxTouchPoints } = window.navigator;
  return (
    /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent) ||
    (/Macintosh/.test(userAgent) && maxTouchPoints > 1) // o iPad diz que é um Mac
  );
}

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
  remoteId = null,
  vehicleTypes = ["car", "motorcycle"],
}: {
  userId: string;
  extensionZip: string;
  extensionVersion: string;
  autoId: string | null;
  /** O pedido do telemóvel que a extensão abriu esta página para fazer. */
  remoteId?: string | null;
  /** Os tipos que este site vende e o utilizador gere (num site só de carros, só carros). */
  vehicleTypes?: FastVehicleType[];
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
  /** O diálogo da conta: "new" para criar, o id para editar. */
  const [accountEdit, setAccountEdit] = useState<string | null>(null);
  const stopRef = useRef(false);
  const autoDone = useRef(false);

  // ---- Servidor: carregar, gravar as diferenças, ver o que os outros Chromes fazem ----
  const sb = useMemo(() => createSupabase(), []);
  const prefsKey = `cm-fast-prefs:${userId}`;
  const workerKey = `cm-fast-worker:${userId}`;
  /** O que está no servidor (pelo que este browser sabe): as alterações gravam-se em relação a isto. */
  const syncedRef = useRef<FastRows | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingRef = useRef(0);
  const [dbError, setDbError] = useState<string | null>(null);
  const [workers, setWorkers] = useState<Record<string, FastWorker | null>>({});
  /** Este perfil do Chrome trabalha só para uma conta ("" = qualquer uma, trocando de conta). */
  const [worksFor, setWorksFor] = useState("");
  const chromeId = useMemo(() => {
    if (typeof window === "undefined") return "";
    try {
      let id = window.localStorage.getItem("cm-fast-chrome");
      if (!id) {
        id = newId();
        window.localStorage.setItem("cm-fast-chrome", id);
      }
      return id;
    } catch {
      return newId();
    }
  }, []);

  const readPrefs = useCallback((): FastPrefs => {
    try {
      const p = JSON.parse(window.localStorage.getItem(prefsKey) || "{}");
      return {
        selectedProfileId:
          typeof p.selectedProfileId === "string" ? p.selectedProfileId : null,
        selectedAdId:
          typeof p.selectedAdId === "string" ? p.selectedAdId : null,
        lastFbUserId:
          typeof p.lastFbUserId === "string" ? p.lastFbUserId : null,
      };
    } catch {
      return {
        selectedProfileId: null,
        selectedAdId: null,
        lastFbUserId: null,
      };
    }
  }, [prefsKey]);

  /** Lê tudo do servidor e põe no ecrã (o servidor passa a ser a referência). */
  const reload = useCallback(
    async (prefs?: FastPrefs) => {
      const { rows, workers: w } = await loadRows(sb);
      const cur = stateRef.current;
      const next = stateFromRows(
        rows,
        prefs ?? {
          selectedProfileId: cur.selectedProfileId,
          selectedAdId: cur.selectedAdId,
          lastFbUserId: cur.lastFbUserId,
        },
      );
      syncedRef.current = rowsFromState(next);
      setWorkers(w);
      setState(next);
      return next;
    },
    [sb],
  );

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        setWorksFor(window.localStorage.getItem(workerKey) ?? "");
        let next = await reload(readPrefs());
        // Primeira vez no servidor: traz o que estava guardado neste browser.
        const legacy = window.localStorage.getItem(storageKey);
        if (!next.profiles.length && legacy) {
          const old = prepareImport(parseFastState(legacy), newId);
          if (old.profiles.length) {
            await applyOps(sb, diffRows(EMPTY_ROWS, rowsFromState(old)));
            next = await reload({
              selectedProfileId: old.selectedProfileId,
              selectedAdId: old.selectedAdId,
              lastFbUserId: old.lastFbUserId,
            });
            toast.success(
              `Os dados do Fast deste browser passaram para o servidor (${old.profiles.length} conta${old.profiles.length === 1 ? "" : "s"}, ${old.ads.length} anúncio${old.ads.length === 1 ? "" : "s"}).`,
            );
          }
          window.localStorage.setItem(`${storageKey}:importado`, legacy);
          window.localStorage.removeItem(storageKey);
        }
      } catch (e) {
        if (alive)
          setDbError(
            e instanceof Error
              ? e.message
              : "Não consegui ler os dados do Fast.",
          );
      } finally {
        if (alive) setLoaded(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [reload, readPrefs, sb, storageKey, workerKey]);

  // Cada alteração no ecrã grava só o que mudou (por ordem).
  useEffect(() => {
    if (!loaded || !syncedRef.current) return;
    const next = rowsFromState(state);
    const ops = diffRows(syncedRef.current, next);
    syncedRef.current = next;
    try {
      window.localStorage.setItem(
        prefsKey,
        JSON.stringify({
          selectedProfileId: state.selectedProfileId,
          selectedAdId: state.selectedAdId,
          lastFbUserId: state.lastFbUserId,
        }),
      );
    } catch {
      // sem espaço: as preferências ficam só em memória
    }
    if (!ops.length) return;
    pendingRef.current++;
    queueRef.current = queueRef.current
      .then(() => applyOps(sb, ops))
      .catch((e) => {
        toast.error(
          e instanceof Error ? e.message : "Não consegui gravar no servidor.",
        );
        // Volta a ler, para o ecrã não mostrar o que não ficou gravado.
        return reload().then(
          () => undefined,
          () => undefined,
        );
      })
      .finally(() => {
        pendingRef.current--;
      });
  }, [state, loaded, sb, prefsKey, reload]);

  // O que os outros perfis do Chrome fizeram (partilhas, grupos, quem está a trabalhar).
  useEffect(() => {
    if (!loaded || dbError) return;
    const timer = window.setInterval(async () => {
      if (document.hidden || pendingRef.current > 0) return;
      const before = stateRef.current;
      try {
        await queueRef.current;
        const { rows, workers: w } = await loadRows(sb);
        setWorkers(w);
        if (stateRef.current !== before || pendingRef.current > 0) return; // mudou entretanto: fica para a próxima
        const next = stateFromRows(rows, {
          selectedProfileId: before.selectedProfileId,
          selectedAdId: before.selectedAdId,
          lastFbUserId: before.lastFbUserId,
        });
        const nextRows = rowsFromState(next);
        if (JSON.stringify(nextRows) === JSON.stringify(syncedRef.current))
          return;
        syncedRef.current = nextRows;
        setState(next);
      } catch {
        // sem rede: tenta outra vez a seguir
      }
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [loaded, dbError, sb]);

  function setWorker(id: string) {
    setWorksFor(id);
    try {
      if (id) window.localStorage.setItem(workerKey, id);
      else window.localStorage.removeItem(workerKey);
    } catch {
      // só em memória
    }
  }

  /** O trabalho em curso neste Chrome (para o sinal de vida da conta). */
  const jobAccountRef = useRef<string | null>(null);
  const jobRef = useRef<Job | null>(null);
  jobRef.current = job;

  /** Reserva a conta para um trabalho neste Chrome; false se outro Chrome a está a usar. */
  async function claim(profileId: string, title: string): Promise<boolean> {
    try {
      const ok = await claimAccount(sb, profileId, chromeId, {
        title,
        done: 0,
        total: 0,
        detail: null,
      });
      if (!ok) {
        const p = profileOf(stateRef.current, profileId);
        problem(
          `A conta «${p?.label ?? ""}» está a trabalhar noutro perfil do Chrome. Espere que termine (ou 3 minutos sem sinal dele).`,
        );
        return false;
      }
      jobAccountRef.current = profileId;
      return true;
    } catch (e) {
      problem(
        e instanceof Error ? e.message : "Não consegui reservar a conta.",
      );
      return false;
    }
  }

  async function release() {
    const id = jobAccountRef.current;
    jobAccountRef.current = null;
    if (id) await releaseAccount(sb, id, chromeId).catch(() => {});
  }

  // Sinal de vida enquanto trabalha (também nas pausas longas entre adesões), e
  // a cada grupo feito: quem pediu do telemóvel vê a contagem a andar.
  const jobActive = !!job;
  const jobDone = job?.done ?? 0;
  useEffect(() => {
    if (!jobActive) return;
    const beat = () => {
      const id = jobAccountRef.current;
      const j = jobRef.current;
      if (!id || !j) return;
      void claimAccount(sb, id, chromeId, {
        title: j.title,
        done: j.done,
        total: j.total,
        detail: j.detail,
      }).catch(() => {});
    };
    beat();
    const t = window.setInterval(beat, 30_000);
    return () => window.clearInterval(t);
  }, [jobActive, jobDone, sb, chromeId]);

  const checkExtension = useCallback(async () => {
    setExt({ state: "checking" });
    try {
      const h = await fastHello();
      setExt(
        h.paired
          ? {
              state: "ready",
              version: h.version,
              fbUserId: h.fbUserId,
              logins: h.logins,
              sessions: h.sessions,
            }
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

  // A conta aberta no Fast: os anúncios, grupos e horários dela.
  const profile = profileOf(state, state.selectedProfileId);
  const scoped = useMemo(
    () => scopeToProfile(state, state.selectedProfileId),
    [state],
  );
  const fbId = profile?.fbUserId ?? null;
  const account = accountOf(state, fbId);
  const liveFb = ext.state === "ready" ? ext.fbUserId : null;
  /** A extensão consegue pôr o Chrome nesta conta (já lá está, ou tem login ou sessão guardados). */
  const canRun = (p: FastProfile | null) =>
    !!p &&
    ext.state === "ready" &&
    (ext.logins.includes(p.id) ||
      (!!p.fbUserId &&
        (liveFb === p.fbUserId || ext.sessions.includes(p.fbUserId))) ||
      (!p.fbUserId && !!liveFb && !profileWithFb(state, liveFb, p.id)));
  const ready = canRun(profile);

  // Os horários vão para a extensão (é ela que abre a página à hora certa).
  // Num perfil do Chrome dedicado a uma conta, só os horários dela.
  const scheduleSig = JSON.stringify(
    schedulesForExtension(
      worksFor
        ? state.schedules.filter((x) => x.profileId === worksFor)
        : state.schedules,
    ),
  );
  useEffect(() => {
    if (!loaded || ext.state !== "ready") return;
    fastSetSchedules(JSON.parse(scheduleSig)).catch(() => {
      // A extensão é antiga (sem horários) ou foi desligada: o aviso fica no cartão da extensão.
    });
  }, [scheduleSig, loaded, ext.state]);

  const ov = useMemo(
    () => overview(scoped, account, new Date()),
    [scoped, account],
  );
  const ad = scoped.ads.find((a) => a.id === scoped.selectedAdId) ?? null;

  /** O que correu mal no último trabalho: um pedido remoto leva-o de volta ao telemóvel. */
  const problemRef = useRef<string | null>(null);
  function problem(message: string) {
    problemRef.current = message;
    toast.error(message);
  }

  /**
   * Põe o Chrome na conta do Facebook do perfil, antes de qualquer trabalho:
   * se já lá está segue; senão a extensão repõe a sessão guardada dessa conta
   * ou sai da atual e entra com o login guardado. Devolve o id da conta.
   */
  async function ensureProfile(profileId: string): Promise<string | null> {
    const p = profileOf(stateRef.current, profileId);
    if (!p) return null;
    if (worksFor && worksFor !== profileId) {
      const mine = profileOf(stateRef.current, worksFor);
      problem(
        `Este perfil do Chrome trabalha para «${mine?.label ?? "outra conta"}». Partilhe «${p.label}» no perfil do Chrome dela (ou mude em «Este Chrome trabalha para»).`,
      );
      return null;
    }
    let h;
    try {
      h = await fastHello();
    } catch {
      problem("A extensão Fast não está ligada neste Chrome.");
      return null;
    }
    if (!h.paired) {
      problem("Este site não está autorizado na extensão Fast.");
      return null;
    }
    setExt({
      state: "ready",
      version: h.version,
      fbUserId: h.fbUserId,
      logins: h.logins,
      sessions: h.sessions,
    });
    const done = (id: string) => {
      setState((s) => ({ ...bindProfile(s, p.id, id), lastFbUserId: id }));
      setExt((e) => (e.state === "ready" ? { ...e, fbUserId: id } : e));
      return id;
    };
    if (p.fbUserId && h.fbUserId === p.fbUserId) return done(h.fbUserId);
    const hasLogin = h.logins.includes(p.id);
    const hasSession = !!p.fbUserId && h.sessions.includes(p.fbUserId);
    if (!hasLogin && !hasSession) {
      // Sem login guardado: só serve a conta que está aberta, se ainda não for de outro perfil.
      if (!p.fbUserId && h.fbUserId) {
        const other = profileWithFb(stateRef.current, h.fbUserId, p.id);
        if (!other) return done(h.fbUserId);
        problem(
          `A conta do Facebook aberta neste Chrome é a de «${other.label}». Guarde o login de «${p.label}» para o Fast entrar nela.`,
        );
        return null;
      }
      problem(
        h.fbUserId
          ? `O Chrome está noutra conta do Facebook. Guarde o login de «${p.label}» (botão ⚙) para o Fast trocar sozinho.`
          : `Sem sessão no Facebook. Guarde o login de «${p.label}» (botão ⚙) ou entre em facebook.com.`,
      );
      return null;
    }
    setJob({
      kind: "login",
      title: `A entrar na conta «${p.label}»`,
      done: 0,
      total: 0,
      detail:
        "Se o Facebook pedir um código ou confirmação, complete-o na janela do Facebook.",
      countdown: 0,
    });
    try {
      const known = stateRef.current.profiles
        .map((x) => x.fbUserId)
        .filter((x): x is string => !!x);
      // Na lista de contas do Facebook, a conta escolhe-se pelo nome dela.
      const names = [p.fbName, p.label].filter((x) => x.trim());
      const r = await fastSwitchAccount(p.id, p.fbUserId, known, names);
      const other = profileWithFb(stateRef.current, r.fbUserId, p.id);
      if (other) {
        problem(
          `Entrou na conta do Facebook de «${other.label}». Confirme o email guardado em «${p.label}».`,
        );
        return null;
      }
      if (r.how !== "already")
        toast.success(`Agora no Facebook como «${p.label}».`);
      return done(r.fbUserId);
    } catch (e) {
      problem(
        e instanceof Error ? e.message : "Não consegui entrar na conta.",
      );
      return null;
    } finally {
      setJob(null);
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
      problem(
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
    // Pelo relógio e não por contagem de segundos: num separador em segundo
    // plano (horários) o Chrome abranda os temporizadores, e a espera não deve
    // esticar por isso.
    const end = Date.now() + seconds * 1000;
    for (let left = seconds; left > 0 && !stopRef.current; ) {
      setJob({ ...base, detail: null, countdown: left });
      await sleep(Math.min(1000, end - Date.now()));
      left = Math.ceil((end - Date.now()) / 1000);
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
    opts: ShareOptions = {},
  ): Promise<ShareCount | null> {
    const target = stateRef.current.ads.find((a) => a.id === adId);
    if (!target || job) return null;
    if (!(await claim(target.profileId, `A partilhar «${target.name}»`)))
      return null;
    try {
      return await shareAdInner(adId, opts);
    } finally {
      await release();
    }
  }

  async function shareAdInner(
    adId: string,
    opts: ShareOptions,
  ): Promise<ShareCount | null> {
    const target = stateRef.current.ads.find((a) => a.id === adId);
    if (!target) return null;
    const fb = await ensureProfile(target.profileId);
    if (!fb) return null;
    stopRef.current = false;

    // A lista da conta: lida da janela de partilha na primeira vez (e de 12 em 12 horas, para juntar grupos novos).
    let acc = accountOf(stateRef.current, fb);
    if (
      !acc.groups.length ||
      !acc.readAt ||
      Date.now() - new Date(acc.readAt).getTime() > REFRESH_AFTER_MS
    ) {
      const read = await refreshGroups(target.url, acc.groups.length > 0);
      if (!read) return null;
      acc = read;
    }
    if (stopRef.current) return null;

    try {
      let run = stateRef.current.runs[adId];
      if (run && run.fbUserId && run.fbUserId !== fb && run.entries.length) {
        problem(
          `Esta execução foi feita com outra conta do Facebook (${run.fbUserId}). Carregue em «Nova execução» para começar com esta.`,
        );
        return null;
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
        const end =
          "Chegou ao fim da lista de grupos para este anúncio. Carregue em «Nova execução» para recomeçar do início.";
        problemRef.current = end;
        toast.info(end);
        return null;
      }
      const runId = run.id;
      const title = `A partilhar «${target.name}»`;
      let previous: FastStatus | null = null;
      let published = 0;
      let tried = 0;
      for (let i = 0; i < batch.length; i++) {
        await opts.beforeGroup?.();
        if (stopRef.current) break;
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
        tried++;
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
          problem(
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
      return { published, tried };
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

  function deleteProfile(id: string) {
    const profile = profileOf(state, id);
    if (job || !profile) return;
    if (activeWorker(workers[id])) {
      toast.error(
        "Esta conta está a trabalhar noutro Chrome. Espere que acabe.",
      );
      return;
    }
    confirmRemoveProfile(state, setState, profile, ext.state === "ready");
  }

  function startOver(adId: string) {
    if (job) return;
    setState((s) => archiveRun(s, adId, new Date()));
    toast.success(
      "Execução guardada no histórico. A próxima começa do início da lista.",
    );
  }

  // ---- Aderir a grupos novos -------------------------------------------------

  async function runJoins(profileId: string, limit?: number) {
    if (job) return;
    if (!(await claim(profileId, "A aderir a grupos novos"))) return;
    try {
      await runJoinsInner(profileId, limit);
    } finally {
      await release();
    }
  }

  async function runJoinsInner(profileId: string, limit?: number) {
    const fb = await ensureProfile(profileId);
    if (!fb) return;
    const p0 = profileOf(stateRef.current, profileId);
    const keywords = cleanKeywords(p0?.joinKeywords ?? "");
    if (!keywords.length) {
      toast.error(
        "Escreva pelo menos uma palavra-chave (ex.: carros usados, motas Porto).",
      );
      setView("grupos");
      return;
    }
    stopRef.current = false;
    const max = limit ?? p0?.joinMax ?? 5;
    let tried = 0;
    let joined = 0;
    const title = "A aderir a grupos novos";
    try {
      // Por palavra-chave: abre a pesquisa e carrega em «Aderir» nos primeiros
      // grupos da página, um a um, saltando os que a conta já conhece.
      for (const kw of keywords) {
        if (stopRef.current || tried >= max) break;
        const want = max - tried;
        setJob({
          kind: "join",
          title,
          done: tried,
          total: max,
          detail: `«${kw}»: a aderir aos primeiros ${want} grupo${want === 1 ? "" : "s"}`,
          countdown: 0,
        });
        const cur = stateRef.current;
        const skipKeys = cur.joins
          .filter((j) => j.fbUserId === fb && JOIN_DONE.includes(j.status))
          .map((j) => j.key);
        const skipNames = accountOf(cur, fb).groups.map((g) => g.name);
        let r;
        try {
          r = await fastJoinFirst(kw, want, skipKeys, skipNames);
        } catch (e) {
          toast.error(
            e instanceof Error ? e.message : `A pesquisa «${kw}» falhou.`,
          );
          continue;
        }
        const at = new Date().toISOString();
        const joins: FastJoin[] = r.results.map((g) => ({
          id: newId(),
          key: g.key,
          name: g.name,
          url: g.url ?? `https://www.facebook.com/groups/${g.key}/`,
          query: kw,
          status: g.status,
          reason: g.reason,
          at,
          fbUserId: fb,
        }));
        tried += joins.length;
        joined += joins.filter(
          (j) => j.status === "joined" || j.status === "requested",
        ).length;
        if (joins.length)
          setState((s) =>
            updateAccount(
              { ...s, joins: [...joins, ...s.joins].slice(0, 1000) },
              fb,
              (acc) => ({
                ...acc,
                groups: joins.reduce(
                  (gs, j) => addJoinedGroup(gs, j),
                  acc.groups,
                ),
              }),
            ),
          );
        if (r.stop) {
          toast.error(
            `Parei: ${r.reason || "o Facebook não deixou continuar."}`,
          );
          break;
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

  // ---- Partilhar remotamente --------------------------------------------------
  //
  // Dois lados: quem pede (ex.: o telemóvel, que não precisa da extensão) grava
  // o pedido e vai vendo como está; um Chrome com a extensão pronta regista-se,
  // pergunta se há pedidos e faz as partilhas como se fosse aqui.

  /** null = ainda não se sabe; "missing" = falta a migração 0065 nesta base de dados. */
  const [remote, setRemote] = useState<RemoteData | "missing" | null>(null);
  const [sending, setSending] = useState(false);
  const [deviceKey, setDeviceKey] = useState<string | null>(null);
  const remoteRunRef = useRef(false);

  const refreshRemote = useCallback(async () => {
    try {
      setRemote(await loadRemote(sb));
    } catch (e) {
      if (e instanceof FastDbError && e.missing) setRemote("missing");
      // sem rede: fica o que se sabia e tenta outra vez a seguir
    }
  }, [sb]);

  const remoteOff = remote === "missing";
  useEffect(() => {
    if (!loaded || dbError || remoteOff) return;
    void refreshRemote();
    const t = window.setInterval(() => {
      if (!document.hidden) void refreshRemote();
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [loaded, dbError, remoteOff, refreshRemote]);

  /** Espera que as alterações feitas no ecrã estejam gravadas no servidor. */
  async function saved() {
    await sleep(50); // o React ainda as pode não ter posto na fila
    await queueRef.current;
  }

  async function shareRemotely(adId: string) {
    if (sending) return;
    setSending(true);
    try {
      await saved();
      await sendRemote(sb, adId);
      await refreshRemote();
      toast.success("Pedido enviado ao computador.");
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Não consegui enviar o pedido.",
      );
    } finally {
      setSending(false);
    }
  }

  async function cancelRemotely(id: string) {
    try {
      await cancelRemote(sb, id);
      await refreshRemote();
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Não consegui cancelar o pedido.",
      );
    }
  }

  // Este Chrome tem a extensão: regista-se e entrega-lhe a chave, para ela
  // saber dos pedidos mesmo com esta página fechada.
  const isWorker = loaded && !dbError && !remoteOff && ext.state === "ready";
  const workerAccount = profileOf(state, worksFor || null)?.id ?? null;
  const hasAccounts = state.profiles.length > 0;
  useEffect(() => {
    if (!isWorker || !hasAccounts) return;
    let alive = true;
    registerDevice(sb, chromeId, workerAccount)
      .then((key) => {
        if (!alive) return;
        setDeviceKey(key);
        // Uma extensão antiga não conhece o pedido: só se vê com esta página aberta.
        return fastSetRemote(SUPABASE_URL, SUPABASE_KEY, key);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isWorker, hasAccounts, workerAccount, sb, chromeId]);

  /** Fica com o pedido, partilha e deixa o resultado para quem pediu. */
  async function runRemote(id: string) {
    if (remoteRunRef.current || job) return;
    remoteRunRef.current = true;
    try {
      // O Chrome pode estar a partilhar para outro site: o pedido espera.
      if ((await fastHello()).busy) return;
      const adId = await claimRemote(sb, id, chromeId);
      if (!adId) return;
      const alive = async () => {
        const status = await beatRemote(sb, id).catch(() => null);
        if (status === "cancelled") stopRef.current = true;
      };
      const timer = window.setInterval(() => void alive(), 20_000);
      let result = remoteResult(null, "O computador falhou a meio.");
      try {
        // Lê outra vez: o anúncio, os filtros ou a execução podem ter acabado de mudar no telemóvel.
        await saved();
        const fresh = await reload();
        stateRef.current = fresh;
        const target = fresh.ads.find((a) => a.id === adId);
        if (!target) result = remoteResult(null, "O anúncio já não existe.");
        else {
          setState((s) => ({
            ...s,
            selectedProfileId: target.profileId,
            selectedAdId: target.id,
          }));
          toast.info(`Pedido remoto: partilhar «${target.name}».`);
          problemRef.current = null;
          const count = await shareAd(adId, { beforeGroup: alive });
          result = remoteResult(count, problemRef.current);
          await saved();
        }
      } catch (e) {
        result = remoteResult(
          null,
          e instanceof Error ? e.message : "O computador falhou a meio.",
        );
      } finally {
        window.clearInterval(timer);
        await finishRemote(sb, id, result.ok, result.message).catch(() => {});
        void refreshRemote();
      }
    } catch {
      // Sem rede ou sem extensão: o pedido fica à espera.
    } finally {
      remoteRunRef.current = false;
    }
  }
  const runRemoteRef = useRef(runRemote);
  runRemoteRef.current = runRemote;

  // Com a página aberta no computador, os pedidos começam em segundos.
  useEffect(() => {
    if (!deviceKey || !isWorker) return;
    const t = window.setInterval(async () => {
      if (jobRef.current || remoteRunRef.current) return;
      const id = await pingRemote(sb, deviceKey).catch(() => null);
      if (id) await runRemoteRef.current(id);
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [deviceKey, isWorker, sb]);

  // A extensão abriu esta página para um pedido (?remoto=<id>): fá-lo e fecha o separador.
  const remoteDone = useRef(false);
  useEffect(() => {
    if (!remoteId || remoteDone.current || !loaded || ext.state !== "ready")
      return;
    remoteDone.current = true;
    router.replace("/admin/partilhas/fast");
    void runRemoteRef.current(remoteId).finally(() => fastAutoDone());
  }, [remoteId, loaded, ext.state, router]);

  // ---- Horários: correr o que a extensão pediu (?auto=<id>) ------------------

  useEffect(() => {
    if (!autoId || autoDone.current || !loaded || ext.state !== "ready") return;
    autoDone.current = true;
    const item = stateRef.current.schedules.find((x) => x.id === autoId);
    router.replace("/admin/partilhas/fast");
    if (!item || !item.enabled) return void fastAutoDone();
    if (worksFor && item.profileId !== worksFor) return void fastAutoDone();
    void (async () => {
      try {
        // Vários perfis do Chrome podem ter o mesmo horário: só um o corre.
        let mine = false;
        try {
          mine = await claimSchedule(sb, item.id);
        } catch (e) {
          toast.error(
            e instanceof Error ? e.message : "Não consegui marcar o horário.",
          );
          return;
        }
        if (!mine) {
          toast.info("Este horário já correu noutro perfil do Chrome.");
          return;
        }
        const ranAt = new Date().toISOString();
        setState((s) => ({
          ...s,
          selectedProfileId: item.profileId,
          ...(item.adId ? { selectedAdId: item.adId } : {}),
          schedules: s.schedules.map((x) =>
            x.id === item.id ? { ...x, lastRunAt: ranAt } : x,
          ),
        }));
        toast.info(
          `Horário: ${item.kind === "join" ? "procurar e aderir a grupos" : "partilhar"} (${describeSchedule(item.weekdays, item.at)}, ${item.limit} grupos).`,
        );
        if (item.kind === "join") await runJoins(item.profileId, item.limit);
        else if (item.adId)
          await shareAd(item.adId, { limit: item.limit, wrap: true });
      } finally {
        // Fecha o separador do backoffice que a extensão abriu para o horário.
        await fastAutoDone();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoId, loaded, ext.state]);

  if (!loaded) return <p className="text-sm text-paper/50">A carregar…</p>;
  if (dbError)
    return (
      <section className="card mx-auto max-w-2xl space-y-3 p-6">
        <h2 className="text-lg font-semibold text-paper">
          O Fast não consegue ler os dados
        </h2>
        <p className="text-sm text-paper/60">{dbError}</p>
        <p className="text-xs text-paper/45">
          O Fast guarda as contas, os anúncios, os grupos e o histórico no
          Supabase (migração 0060), para vários perfis do Chrome trabalharem ao
          mesmo tempo. Os dados que estavam neste browser continuam guardados e
          passam para o servidor da primeira vez que a página abrir sem erro.
        </p>
      </section>
    );

  const busy = !!job;
  // O pedido remoto do anúncio aberto (sem a migração 0065 o botão não aparece).
  const lastRequest =
    remote && remote !== "missing" && ad
      ? (remote.requests.find((r) => r.ad_id === ad.id) ?? null)
      : null;
  const adRemote: AdRemote | null =
    remote && remote !== "missing"
      ? {
          notice: lastRequest
            ? remoteNotice(
                lastRequest,
                remote.devices,
                workers[lastRequest.account_id],
              )
            : null,
          sending,
          onSend: (id) => void shareRemotely(id),
          onCancel: () => lastRequest && void cancelRemotely(lastRequest.id),
        }
      : null;
  // Pode-se ver as outras contas enquanto este Chrome trabalha: o trabalho
  // segue com o anúncio e a conta com que começou.
  function selectProfile(id: string) {
    setState((s) => ({
      ...s,
      selectedProfileId: id,
      selectedAdId: s.ads.find((a) => a.profileId === id)?.id ?? null,
    }));
  }

  const dialogs = (
    <>
      {accountEdit &&
        (accountEdit === "new" || profileOf(state, accountEdit)) && (
          <AccountDialog
            state={state}
            setState={setState}
            profile={
              accountEdit === "new" ? null : profileOf(state, accountEdit)
            }
            ext={ext}
            onSaved={() => void checkExtension()}
            onClose={() => setAccountEdit(null)}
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
    </>
  );

  if (!profile)
    return (
      <div className="space-y-6">
        <ExtensionBar
          ext={ext}
          zip={extensionZip}
          version={extensionVersion}
          onRetry={() => void checkExtension()}
        />
        <section className="card mx-auto max-w-2xl space-y-4 p-6 text-center">
          <h2 className="text-lg font-semibold text-paper">
            Comece por adicionar uma conta do Facebook
          </h2>
          <p className="text-sm text-paper/60">
            Cada conta tem os seus anúncios, a sua lista de grupos e os seus
            horários. Guarde o login de cada conta e o Fast entra na conta certa
            antes de partilhar.
          </p>
          <button
            type="button"
            className="btn-primary"
            onClick={() => setAccountEdit("new")}
          >
            + Adicionar conta
          </button>
        </section>
        {dialogs}
      </div>
    );

  return (
    <div className="space-y-6">
      <ExtensionBar
        ext={ext}
        zip={extensionZip}
        version={extensionVersion}
        onRetry={() => void checkExtension()}
      />

      {job && <JobBar job={job} onStop={() => (stopRef.current = true)} />}

      <AccountsBar
        state={state}
        ext={ext}
        busy={busy}
        workers={workers}
        chromeId={chromeId}
        worksFor={worksFor}
        onWorksFor={setWorker}
        onSelect={selectProfile}
        onAdd={() => setAccountEdit("new")}
        onEdit={(id) => setAccountEdit(id)}
        onDelete={deleteProfile}
      />
      {job && state.profiles.length > 1 && (
        <p className="rounded-2xl border border-sky-400/20 bg-sky-400/5 px-4 py-3 text-xs text-paper/65">
          Este Chrome está ocupado com o trabalho acima: pode ver as outras
          contas, mas só partilha com uma de cada vez (o Facebook só tem uma
          conta aberta por perfil do Chrome). Para pôr outra conta a partilhar
          ao mesmo tempo, abra o Fast noutro perfil do Chrome com a extensão e
          escolha nele «Este Chrome trabalha para» essa conta.
        </p>
      )}

      <OverviewPanel data={ov} />

      <nav
        aria-label="Fast"
        className="flex w-fit gap-1 rounded-full border border-white/10 p-1"
      >
        {(
          [
            ["anuncios", `Anúncios (${scoped.ads.length})`],
            ["grupos", `Grupos (${account.groups.length})`],
            ["horarios", `Horários (${scoped.schedules.length})`],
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
          state={scoped}
          setState={setState}
          account={account}
          profileId={profile.id}
          vehicleTypes={vehicleTypes}
          ad={ad}
          busy={busy}
          ready={ready}
          noExtension={ext.state === "missing"}
          remote={adRemote}
          onShare={(id) => void shareAd(id)}
          onStartOver={startOver}
          onOpenRun={setOpenRun}
          onDeleteRun={deleteRun}
        />
      )}
      {view === "grupos" && (
        <GroupsView
          state={scoped}
          setState={setState}
          account={account}
          fbId={fbId}
          ad={ad}
          busy={busy}
          ready={ready}
          onRefresh={async () => {
            const a = ad ?? scoped.ads[0];
            if (!a) {
              toast.error(
                "Guarde primeiro um anúncio desta conta: a lista é lida na janela «Partilhar» de um anúncio.",
              );
              return;
            }
            if (!(await claim(profile.id, "A ler a lista de grupos"))) return;
            try {
              if (await ensureProfile(profile.id)) await refreshGroups(a.url);
            } finally {
              await release();
            }
          }}
          onJoin={() => void runJoins(profile.id)}
          fbProfile={profile.id}
        />
      )}
      {view === "horarios" && (
        <SchedulesView
          state={scoped}
          setState={setState}
          profileId={profile.id}
          extReady={ext.state === "ready"}
        />
      )}

      {dialogs}
    </div>
  );
}

/** Pergunta e apaga a conta, os anúncios, as execuções, os horários e o login guardado na extensão. */
function confirmRemoveProfile(
  state: FastState,
  setState: SetState,
  profile: FastProfile,
  extReady: boolean,
): boolean {
  const ads = state.ads.filter((a) => a.profileId === profile.id).length;
  if (
    !window.confirm(
      `Apagar a conta «${profile.label}», ${ads === 1 ? "o anúncio dela" : `os ${ads} anúncios dela`}, as execuções e os horários? Não dá para desfazer.`,
    )
  )
    return false;
  if (extReady)
    void fastForgetLogin(profile.id, profile.fbUserId).catch(() => {});
  setState((s) => removeProfile(s, profile.id));
  toast.success(`Conta «${profile.label}» apagada.`);
  return true;
}

function TrashIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
    </svg>
  );
}

/** Pergunta e apaga o anúncio, as execuções e os horários dele. */
function confirmRemoveAd(setState: SetState, ad: FastAd) {
  if (
    !window.confirm(
      `Apagar o anúncio «${ad.name}», as execuções e os horários dele? Não dá para desfazer.`,
    )
  )
    return;
  setState((s) => {
    const runs = { ...s.runs };
    delete runs[ad.id];
    const ads = s.ads.filter((a) => a.id !== ad.id);
    return {
      ...s,
      ads,
      runs,
      history: s.history.filter((r) => r.adId !== ad.id),
      selectedAdId: ads.find((a) => a.profileId === ad.profileId)?.id ?? null,
      schedules: s.schedules.filter((x) => x.adId !== ad.id),
    };
  });
  toast.success(`Anúncio «${ad.name}» apagado.`);
}

// ---------------------------------------------------------------------------
// Contas do Facebook
// ---------------------------------------------------------------------------

function AccountsBar({
  state,
  ext,
  busy,
  workers,
  chromeId,
  worksFor,
  onWorksFor,
  onSelect,
  onAdd,
  onEdit,
  onDelete,
}: {
  state: FastState;
  ext: ExtState;
  busy: boolean;
  workers: Record<string, FastWorker | null>;
  chromeId: string;
  worksFor: string;
  onWorksFor: (id: string) => void;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const live = ext.state === "ready" ? ext.fbUserId : null;
  return (
    <section aria-label="Contas do Facebook" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs uppercase tracking-wide text-paper/40">
          Conta do Facebook
        </p>
        <label
          className="flex items-center gap-2 text-xs text-paper/55"
          title="Com vários perfis do Chrome, cada um trabalha numa conta: os horários dessa conta correm nele, e as partilhas das outras contas ficam para os perfis delas."
        >
          Este Chrome trabalha para
          <select
            className="field h-8 !w-auto py-0 text-xs"
            value={worksFor}
            disabled={busy}
            onChange={(e) => onWorksFor(e.target.value)}
          >
            <option value="">Todas as contas (troca de conta)</option>
            {state.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="-mx-1 flex flex-wrap gap-2 px-1">
        {state.profiles.map((p) => {
          const active = p.id === state.selectedProfileId;
          const isLive = !!p.fbUserId && p.fbUserId === live;
          const hasLogin = ext.state === "ready" && ext.logins.includes(p.id);
          const ads = state.ads.filter((a) => a.profileId === p.id).length;
          const w = activeWorker(workers[p.id]);
          const here = w?.chrome === chromeId;
          const status = w
            ? `${here ? "a trabalhar aqui" : "a trabalhar noutro Chrome"}${w.total ? ` · ${w.done ?? 0}/${w.total}` : ""}`
            : worksFor === p.id
              ? "este Chrome"
              : isLive
                ? "aberta neste Chrome"
                : hasLogin
                  ? "login guardado"
                  : p.fbUserId
                    ? "sem login guardado"
                    : "ainda não entrou";
          return (
            <div
              key={p.id}
              className={`flex items-stretch overflow-hidden rounded-2xl border transition-colors ${
                active
                  ? "border-accent/60 bg-accent/10"
                  : "border-white/10 hover:border-white/20"
              }`}
            >
              <button
                type="button"
                aria-pressed={active}
                onClick={() => onSelect(p.id)}
                className="flex items-center gap-2.5 px-3.5 py-2 text-left disabled:opacity-50"
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${w ? "animate-pulse bg-accent" : isLive ? "bg-emerald-400" : hasLogin ? "bg-sky-400" : "bg-paper/25"}`}
                  aria-hidden
                />
                <span className="min-w-0">
                  <span
                    className={`block max-w-[14rem] truncate text-sm font-medium ${active ? "text-paper" : "text-paper/70"}`}
                  >
                    {p.label}
                  </span>
                  <span className="block text-[11px] text-paper/45">
                    {ads} anúncio{ads === 1 ? "" : "s"} · {status}
                  </span>
                </span>
              </button>
              {active && (
                <button
                  type="button"
                  title="Editar conta e login"
                  aria-label={`Editar a conta ${p.label}`}
                  disabled={busy}
                  onClick={() => onEdit(p.id)}
                  className="border-l border-white/10 px-3 text-paper/50 hover:bg-white/5 hover:text-paper disabled:opacity-50"
                >
                  ⚙
                </button>
              )}
              {active && (
                <button
                  type="button"
                  title="Apagar esta conta"
                  aria-label={`Apagar a conta ${p.label}`}
                  disabled={busy || !!w}
                  onClick={() => onDelete(p.id)}
                  className="border-l border-white/10 px-2.5 text-paper/45 hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-50"
                >
                  <TrashIcon />
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          disabled={busy}
          onClick={onAdd}
          className="rounded-2xl border border-dashed border-white/15 px-3.5 py-2 text-sm text-paper/60 transition-colors hover:text-paper disabled:opacity-50"
        >
          + Conta
        </button>
      </div>
    </section>
  );
}

function AccountDialog({
  state,
  setState,
  profile,
  ext,
  onSaved,
  onClose,
}: {
  state: FastState;
  setState: SetState;
  profile: FastProfile | null;
  ext: ExtState;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(profile?.label ?? "");
  const [email, setEmail] = useState(profile?.email ?? "");
  const [fbName, setFbName] = useState(profile?.fbName ?? "");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const extReady = ext.state === "ready";
  const hasLogin = !!profile && extReady && ext.logins.includes(profile.id);
  const live = extReady ? ext.fbUserId : null;
  const liveOwner = live ? profileWithFb(state, live) : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const name = label.trim().slice(0, 60);
    if (!name)
      return void toast.error("Dê um nome à conta (ex.: Stand, Pessoal).");
    if (password && !email.trim() && !fbName.trim())
      return void toast.error(
        "Escreva o nome da conta no Facebook ou o email, para o Fast a encontrar no login.",
      );
    if (password && !extReady)
      return void toast.error(
        "A extensão Fast tem de estar ligada para guardar o login.",
      );
    setSaving(true);
    const id = profile?.id ?? newId();
    try {
      if (password) await fastSaveLogin(id, email.trim(), password);
    } catch (err) {
      setSaving(false);
      return void toast.error(
        err instanceof Error ? err.message : "Não consegui guardar o login.",
      );
    }
    setState((s) => {
      if (profile)
        return {
          ...s,
          profiles: s.profiles.map((p) =>
            p.id === id
              ? {
                  ...p,
                  label: name,
                  email: email.trim().slice(0, 200),
                  fbName: fbName.trim().slice(0, 100),
                }
              : p,
          ),
        };
      const created: FastProfile = {
        id,
        label: name,
        email: email.trim().slice(0, 200),
        fbName: fbName.trim().slice(0, 100),
        fbUserId: null,
        createdAt: new Date().toISOString(),
        joinKeywords: "",
        joinMax: 5,
      };
      return {
        ...s,
        profiles: [...s.profiles, created],
        selectedProfileId: id,
        selectedAdId: null,
      };
    });
    toast.success(
      profile
        ? password
          ? "Conta e login guardados."
          : "Conta guardada."
        : password
          ? "Conta criada com o login guardado. Adicione os anúncios dela."
          : "Conta criada. Adicione os anúncios dela.",
    );
    onSaved();
    onClose();
  }

  async function forget() {
    if (!profile) return;
    try {
      await fastForgetLogin(profile.id, profile.fbUserId);
      toast.success("Login e sessão desta conta apagados da extensão.");
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não consegui apagar.");
    }
  }

  function remove() {
    if (!profile || !confirmRemoveProfile(state, setState, profile, extReady))
      return;
    onSaved();
    onClose();
  }

  return (
    <Modal
      title={profile ? `Conta «${profile.label}»` : "Nova conta do Facebook"}
      subtitle={
        profile?.fbUserId
          ? `Conta do Facebook ${profile.fbUserId}`
          : "Fica associada à conta do Facebook na primeira vez que o Fast entra nela."
      }
      onClose={onClose}
    >
      <form onSubmit={save} className="space-y-4">
        <label className="block text-sm">
          <span className="field-label">Nome</span>
          <input
            className="field mt-1"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Stand CoreMotors"
            maxLength={60}
            required
            autoFocus
          />
        </label>
        <label className="block text-sm">
          <span className="field-label">Nome no Facebook</span>
          <input
            className="field mt-1"
            value={fbName}
            onChange={(e) => setFbName(e.target.value)}
            placeholder="Duarte Sll"
            maxLength={100}
            autoComplete="off"
          />
          <span className="mt-1 block text-xs text-paper/45">
            Como aparece na lista «Iniciar sessão no Facebook». O Fast clica
            nesse nome e põe só a palavra-passe; se não o encontrar, usa «Usar
            outro perfil» com o email.
          </span>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="field-label">Email ou telefone do Facebook</span>
            <input
              className="field mt-1"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="off"
              maxLength={200}
            />
          </label>
          <label className="block text-sm">
            <span className="field-label">
              Palavra-passe{hasLogin ? " (deixe vazio para manter)" : ""}
            </span>
            <input
              type="password"
              className="field mt-1"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              maxLength={200}
            />
          </label>
        </div>
        <p className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-xs text-paper/55">
          A palavra-passe vai só para a extensão Fast deste Chrome (não fica
          nesta página nem no servidor). Antes de partilhar, o Fast vê se o
          Facebook está nesta conta; se não estiver, sai da outra e entra nesta.
          Se o Facebook pedir um código de confirmação, introduza-o na janela do
          Facebook e o Fast continua.
          {hasLogin && (
            <span className="mt-1 block text-sky-300">
              Login guardado na extensão.
            </span>
          )}
        </p>
        {profile && !profile.fbUserId && live && !liveOwner && (
          <button
            type="button"
            className="btn-ghost w-full"
            onClick={() => {
              setState((s) => bindProfile(s, profile.id, live));
              toast.success(`Conta associada ao Facebook ${live}.`);
              onClose();
            }}
          >
            Usar a conta aberta neste Chrome ({live})
          </button>
        )}
        <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-4">
          {profile && (
            <>
              <button
                type="button"
                className="btn-ghost text-sm text-red-300 hover:text-red-200"
                onClick={remove}
              >
                Apagar conta
              </button>
              {hasLogin && (
                <button
                  type="button"
                  className="btn-ghost text-sm"
                  onClick={() => void forget()}
                >
                  Esquecer login
                </button>
              )}
            </>
          )}
          <button
            type="submit"
            className="btn-primary ml-auto"
            disabled={saving}
          >
            {saving ? "A guardar…" : "Guardar"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Anúncios (um separador por anúncio)
// ---------------------------------------------------------------------------

type SetState = React.Dispatch<React.SetStateAction<FastState>>;

/** «Partilhar remotamente» no anúncio aberto: o último pedido dele e o que se pode fazer. */
type AdRemote = {
  notice: RemoteNotice | null;
  sending: boolean;
  onSend: (adId: string) => void;
  onCancel: () => void;
};

const REMOTE_DOT: Record<RemoteNotice["tone"], string> = {
  wait: "animate-pulse bg-sky-400",
  work: "animate-pulse bg-accent",
  good: "bg-emerald-400",
  bad: "bg-rose-400",
  off: "bg-paper/30",
};

function AdsView({
  state,
  setState,
  account,
  profileId,
  vehicleTypes,
  ad,
  busy,
  ready,
  noExtension,
  remote,
  onShare,
  onStartOver,
  onOpenRun,
  onDeleteRun,
}: {
  state: FastState;
  setState: SetState;
  account: FastAccount;
  profileId: string;
  vehicleTypes: FastVehicleType[];
  ad: FastAd | null;
  busy: boolean;
  ready: boolean;
  noExtension: boolean;
  remote: AdRemote | null;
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
            <div
              key={a.id}
              className={`flex shrink-0 items-stretch overflow-hidden rounded-2xl border transition-colors ${
                active
                  ? "border-accent/60 bg-accent/10 text-paper"
                  : "border-white/10 text-paper/60 hover:border-white/20 hover:text-paper"
              }`}
            >
              <button
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setState((s) => ({ ...s, selectedAdId: a.id }))}
                className="flex items-center gap-2 px-3.5 py-2 text-left disabled:opacity-50"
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
              {active && (
                <button
                  type="button"
                  title="Apagar este anúncio"
                  aria-label={`Apagar o anúncio ${a.name}`}
                  disabled={busy}
                  onClick={() => confirmRemoveAd(setState, a)}
                  className="border-l border-white/10 px-2.5 text-paper/45 hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-50"
                >
                  <TrashIcon />
                </button>
              )}
            </div>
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
          noExtension={noExtension}
          remote={remote}
          onShare={onShare}
          onStartOver={onStartOver}
          onOpenRun={onOpenRun}
          onDeleteRun={onDeleteRun}
        />
      ) : (
        <NewAdForm
          setState={setState}
          profileId={profileId}
          vehicleTypes={vehicleTypes}
        />
      )}
    </div>
  );
}

function NewAdForm({
  setState,
  profileId,
  vehicleTypes,
}: {
  setState: SetState;
  profileId: string;
  vehicleTypes: FastVehicleType[];
}) {
  const types: FastVehicleType[] = vehicleTypes.length
    ? vehicleTypes
    : ["car", "motorcycle"];
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [type, setType] = useState<FastVehicleType>(types[0]!);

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
      profileId,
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
        {/* «Carro/Mota» só num site com os dois tipos. */}
        {types.length > 1 && (
          <div
            role="radiogroup"
            aria-label="Tipo"
            className="flex gap-1 rounded-full border border-white/10 p-1"
          >
            {types.map((t) => (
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
        )}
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
  noExtension,
  remote,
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
  noExtension: boolean;
  remote: AdRemote | null;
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
    if (!busy) confirmRemoveAd(setState, ad);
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
            className="btn-ghost flex items-center gap-1.5 text-sm text-rose-300 hover:text-rose-200 disabled:opacity-50"
            onClick={remove}
            disabled={busy}
          >
            <TrashIcon />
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
            className={`${ready || !remote ? "btn-primary" : "btn-ghost"} min-w-[11rem]`}
            disabled={busy || !ready || finished}
            onClick={() => onShare(ad.id)}
          >
            {started
              ? `Continuar (${nextCount})`
              : `Partilhar em ${nextCount} grupo${nextCount === 1 ? "" : "s"}`}
          </button>
          {remote && (
            <button
              type="button"
              className={ready ? "btn-ghost" : "btn-primary"}
              title="Pede a um computador seu, com o Chrome aberto e a extensão Fast, para fazer esta partilha"
              disabled={
                busy || finished || remote.sending || !!remote.notice?.open
              }
              onClick={() => remote.onSend(ad.id)}
            >
              {remote.sending ? "A enviar…" : "Partilhar remotamente"}
            </button>
          )}
          <button
            type="button"
            className="btn-ghost"
            disabled={busy || !run || remote?.notice?.tone === "work"}
            onClick={() => onStartOver(ad.id)}
          >
            Nova execução
          </button>
          {!ready && !(remote && noExtension) && (
            <span className="text-xs text-amber-300">
              Ligue a extensão Fast e guarde o login desta conta (⚙ ao lado do
              nome) para o Fast entrar nela e partilhar.
            </span>
          )}
        </div>
        {remote?.notice && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.02] px-4 py-3"
          >
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${REMOTE_DOT[remote.notice.tone]}`}
              aria-hidden
            />
            <p className="min-w-0 flex-1 text-sm text-paper/70">
              {remote.notice.text}
            </p>
            {remote.notice.open && (
              <button
                type="button"
                className="btn-ghost"
                onClick={remote.onCancel}
              >
                {remote.notice.tone === "work" ? "Parar" : "Cancelar"}
              </button>
            )}
          </div>
        )}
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
  fbProfile,
}: {
  fbProfile: string;
  state: FastState;
  setState: SetState;
  account: FastAccount;
  fbId: string | null;
  ad: FastAd | null;
  busy: boolean;
  ready: boolean;
  onRefresh: () => void | Promise<void>;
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
              fbProfile &&
              setState((s) =>
                updateProfile(s, fbProfile, { joinKeywords: e.target.value }),
              )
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
              fbProfile &&
              setState((s) =>
                updateProfile(s, fbProfile, {
                  joinMax: Math.max(
                    1,
                    Math.min(50, Math.floor(Number(e.target.value) || 1)),
                  ),
                }),
              )
            }
          />
          grupos de cada vez
        </label>
        <p
          className={`text-xs ${joins24 >= JOIN_RECOMMENDED_PER_DAY ? "text-amber-300" : "text-paper/40"}`}
        >
          Abre a pesquisa de cada palavra-chave e carrega em «Aderir» nos
          primeiros grupos da página, um a um (uns segundos entre cada),
          saltando os que esta conta já tem. Hoje (24 h): {joins24} adesões.
          Recomendado até {JOIN_RECOMMENDED_PER_DAY} por dia, para o Facebook
          não bloquear a conta.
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
  profileId,
  extReady,
}: {
  state: FastState;
  setState: SetState;
  profileId: string;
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
      profileId,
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
  // Num telemóvel não há nada para instalar: quem partilha é o computador.
  if (ext.state === "missing" && isHandheld())
    return (
      <section className="card flex items-center gap-3 px-4 py-3">
        <span
          className={`h-2.5 w-2.5 shrink-0 rounded-full ${dot}`}
          aria-hidden
        />
        <p className="min-w-0 flex-1 text-sm text-paper/70">
          Neste aparelho não precisa da extensão: abra o anúncio e use
          «Partilhar remotamente». Quem partilha é o computador.
        </p>
      </section>
    );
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
