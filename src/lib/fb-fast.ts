/**
 * Partilhas «Fast»: a versão simples das partilhas no Facebook.
 *
 * O utilizador guarda o anúncio (link, nome, valor, carro ou mota), escolhe
 * quantos grupos quer de cada vez e carrega em «Partilhar». A extensão
 * «CoreMotors Partilhas Fast» abre o anúncio, «Partilhar → Grupo», escolhe o
 * próximo grupo e publica; volta a abrir o anúncio para o seguinte, e assim
 * por diante. Cada grupo fica registado na execução em curso; «Começar de
 * novo» passa-a para o histórico.
 *
 * Aqui ficam só as regras (sem browser): que grupos servem a cada anúncio,
 * qual é o próximo lote e como se lê o estado guardado.
 */
import { groupCategory, isFacebookUrl, type ShareResultStatus } from "@/lib/fb-shares";
import { JOIN_DONE, isValidTime, pickJoinCandidates, type FoundGroup } from "@/lib/fb-discovery";
import type { FbJoinStatus } from "@/lib/supabase/database.types";

export type FastVehicleType = "car" | "motorcycle";

/** O tipo do grupo, pelo nome. */
export type FastGroupKind = "car" | "moto" | "both" | "general" | "untyped" | "classic" | "parts" | "other";

export const FAST_KIND_LABEL: Record<FastGroupKind, string> = {
  car: "Carros",
  moto: "Motas",
  both: "Carros e motas",
  general: "Geral",
  untyped: "Sem tipo",
  classic: "Clássicos",
  parts: "Peças",
  other: "Outros artigos",
};

export function fastGroupKind(name: string): FastGroupKind {
  switch (groupCategory(name)) {
    case "carros":
      return "car";
    case "motas":
      return "moto";
    case "carros_motas":
      return "both";
    case "vendas":
      return "general";
    case "classicos":
      return "classic";
    case "pecas":
      return "parts";
    case "outros":
      return "other";
    default:
      return "untyped";
  }
}

/** Em que tipos de grupo o utilizador quer publicar. */
export interface FastFilters {
  /** Grupos dedicados ao tipo do anúncio (carros para um carro, motas para uma mota; «carros e motas» para os dois). */
  dedicated: boolean;
  /** Compra e venda em geral (marketplace, classificados…). */
  general: boolean;
  /** Grupos cujo nome não diz nada (nem viaturas nem vendas). */
  untyped: boolean;
  classic: boolean;
  parts: boolean;
}

export const DEFAULT_FAST_FILTERS: FastFilters = {
  dedicated: true,
  general: true,
  untyped: false,
  classic: false,
  parts: false,
};

/**
 * O grupo serve para este anúncio? A única regra fixa: um carro nunca vai para
 * um grupo de motas, e uma mota nunca vai para um grupo de carros. O resto
 * vem dos filtros escolhidos. Grupos de outros artigos (imóveis, bilhetes…)
 * ficam sempre de fora.
 */
export function isFastEligible(kind: FastGroupKind, type: FastVehicleType, filters: FastFilters): boolean {
  switch (kind) {
    case "other":
      return false;
    case "car":
      return type === "car" && filters.dedicated;
    case "moto":
      return type === "motorcycle" && filters.dedicated;
    case "both":
      return filters.dedicated;
    case "general":
      return filters.general;
    case "untyped":
      return filters.untyped;
    case "classic":
      return filters.classic;
    case "parts":
      return filters.parts;
  }
}

export interface FastGroup {
  key: string;
  name: string;
  url: string | null;
}

export interface FastAd {
  id: string;
  url: string;
  name: string;
  price: number | null;
  type: FastVehicleType;
  createdAt: string;
  /** Onde publicar este anúncio. */
  filters: FastFilters;
  /** Quantos grupos de cada vez. */
  batchSize: number;
}

export type FastStatus = ShareResultStatus;

export const FAST_STATUS_LABEL: Record<FastStatus, string> = {
  confirmed: "Publicado",
  pending: "Para aprovação",
  uncertain: "Por confirmar",
  rate_limited: "Limite do Facebook",
  failed: "Não submetido",
  attention: "Precisa de atenção",
};

export interface FastEntry {
  groupKey: string;
  groupName: string;
  groupUrl: string | null;
  status: FastStatus;
  reason: string;
  postUrl?: string;
  at: string;
}

/** Uma execução: um anúncio partilhado grupo a grupo, em um ou mais lotes. */
export interface FastRun {
  id: string;
  number: number;
  adId: string;
  adName: string;
  adUrl: string;
  adType: FastVehicleType;
  startedAt: string;
  endedAt: string | null;
  entries: FastEntry[];
}

/**
 * Estados que contam como «este grupo já foi tratado nesta execução». O limite
 * do Facebook e os pedidos de atenção não chegaram a submeter: o grupo volta a
 * ser tentado no lote seguinte.
 */
export function isDone(status: FastStatus): boolean {
  return status !== "rate_limited" && status !== "attention";
}

export function doneKeys(run: Pick<FastRun, "entries"> | null): Set<string> {
  const keys = new Set<string>();
  for (const e of run?.entries ?? []) if (isDone(e.status)) keys.add(e.groupKey);
  return keys;
}

/** Os grupos que servem a este anúncio, pela ordem da lista, sem os excluídos à mão. */
export function eligibleGroups<G extends FastGroup>(
  groups: readonly G[],
  type: FastVehicleType,
  filters: FastFilters,
  excluded: ReadonlySet<string>,
): G[] {
  return groups.filter((g) => !excluded.has(g.key) && isFastEligible(fastGroupKind(g.name), type, filters));
}

/** O próximo lote: até `size` grupos que servem e ainda não foram tratados nesta execução. */
export function nextBatch<G extends FastGroup>(
  groups: readonly G[],
  type: FastVehicleType,
  filters: FastFilters,
  excluded: ReadonlySet<string>,
  run: Pick<FastRun, "entries"> | null,
  size: number,
): G[] {
  const done = doneKeys(run);
  const n = Math.max(1, Math.min(MAX_BATCH, Math.floor(size) || 1));
  return eligibleGroups(groups, type, filters, excluded)
    .filter((g) => !done.has(g.key))
    .slice(0, n);
}

export const MAX_BATCH = 50;

/**
 * Pára o lote depois deste resultado? Limites, verificações e erros param; um
 * «Por confirmar» isolado não (o Facebook às vezes não mostra o aviso), mas
 * dois seguidos sim.
 */
export function shouldStop(result: { status: FastStatus; stop: boolean }, previous: FastStatus | null): boolean {
  if (result.status === "uncertain") return previous === "uncertain";
  return result.stop;
}

/** «1 234 €» ou "" quando não há valor. */
export function formatPrice(price: number | null): string {
  return price === null ? "" : `${price.toLocaleString("pt-PT")} €`;
}

/** O valor escrito pelo utilizador («12.500», «12 500 €») em euros, ou null. */
export function parsePrice(value: string): number | null {
  const digits = String(value ?? "").replace(/[^\d]/g, "");
  if (!digits) return null;
  const n = Number(digits);
  return Number.isFinite(n) && n > 0 && n < 100_000_000 ? n : null;
}

// ---------------------------------------------------------------------------
// Procurar e aderir a grupos novos
// ---------------------------------------------------------------------------

export interface FastJoin {
  key: string;
  name: string;
  url: string;
  query: string;
  status: FbJoinStatus;
  reason: string;
  at: string;
}

const JOIN_STATUSES = new Set<string>(["joined", "requested", "questions", "member", "limited", "failed"]);

/** Os grupos da pesquisa a tentar: não tratados antes, nem já na lista da conta, com a palavra-chave no nome. */
export function fastJoinCandidates(
  found: readonly FoundGroup[],
  query: string,
  joins: readonly Pick<FastJoin, "key" | "status">[],
  groups: readonly Pick<FastGroup, "key">[],
): FoundGroup[] {
  const skip = new Set<string>(groups.map((g) => g.key));
  for (const j of joins) if (JOIN_DONE.includes(j.status)) skip.add(j.key);
  return pickJoinCandidates(found, { keywords: [query], skipKeys: skip });
}

/** Um grupo onde entrou (ou já era membro) passa a poder receber partilhas. */
export function addJoinedGroup(groups: readonly FastGroup[], join: Pick<FastJoin, "key" | "name" | "url" | "status">): FastGroup[] {
  if (join.status !== "joined" && join.status !== "member") return [...groups];
  if (groups.some((g) => g.key === join.key)) return [...groups];
  return [...groups, { key: join.key, name: join.name, url: join.url }];
}

// ---------------------------------------------------------------------------
// Horários
// ---------------------------------------------------------------------------

export interface FastSchedule {
  id: string;
  /** share = partilhar um anúncio (o lote dele); join = procurar e aderir a grupos. */
  kind: "share" | "join";
  adId: string | null;
  at: string;
  weekdays: number[];
  enabled: boolean;
  lastRunAt: string | null;
}

/** O que a extensão precisa de cada horário (ela só abre a página à hora certa). */
export function schedulesForExtension(list: readonly FastSchedule[]): { id: string; at: string; weekdays: number[]; enabled: boolean }[] {
  return list.map(({ id, at, weekdays, enabled }) => ({ id, at, weekdays, enabled }));
}

// ---------------------------------------------------------------------------
// Análise
// ---------------------------------------------------------------------------

export const PUBLISHED: readonly FastStatus[] = ["confirmed", "pending"];

export interface AdStats {
  attempts: number;
  published: number;
  pending: number;
  failed: number;
  /** Grupos diferentes onde o anúncio já foi publicado (em todas as execuções). */
  reached: number;
  /** Grupos que servem ao anúncio hoje. */
  eligible: number;
  runs: number;
}

export function allRuns(state: Pick<FastState, "runs" | "history">): FastRun[] {
  return [...Object.values(state.runs), ...state.history];
}

export function adStats(state: FastState, ad: FastAd): AdStats {
  const runs = allRuns(state).filter((r) => r.adId === ad.id);
  const entries = runs.flatMap((r) => r.entries);
  const reached = new Set(entries.filter((e) => PUBLISHED.includes(e.status)).map((e) => e.groupKey));
  return {
    attempts: entries.length,
    published: entries.filter((e) => PUBLISHED.includes(e.status)).length,
    pending: entries.filter((e) => e.status === "pending").length,
    failed: entries.filter((e) => !PUBLISHED.includes(e.status) && e.status !== "uncertain").length,
    reached: reached.size,
    eligible: eligibleGroups(state.groups, ad.type, ad.filters, new Set(state.excluded)).length,
    runs: runs.filter((r) => r.entries.length).length,
  };
}

/** «AAAA-MM-DD» em Lisboa. */
export function lisbonDay(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export interface Overview {
  published: number;
  today: number;
  attempts: number;
  /** % das tentativas que ficaram publicadas (ou para aprovação); null sem tentativas. */
  successRate: number | null;
  joined: number;
  groups: number;
  runs: number;
  /** Publicações por dia, dos últimos `days` dias (o último é hoje). */
  perDay: { day: string; label: string; published: number; other: number }[];
}

export function overview(state: FastState, now: Date, days = 14): Overview {
  const entries = allRuns(state).flatMap((r) => r.entries);
  const published = entries.filter((e) => PUBLISHED.includes(e.status));
  const today = lisbonDay(now);
  const perDay: Overview["perDay"] = [];
  const index = new Map<string, number>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86_400_000);
    const key = lisbonDay(d);
    index.set(key, perDay.length);
    perDay.push({ day: key, label: `${key.slice(8, 10)}/${key.slice(5, 7)}`, published: 0, other: 0 });
  }
  for (const e of entries) {
    const i = index.get(lisbonDay(new Date(e.at)));
    if (i === undefined) continue;
    if (PUBLISHED.includes(e.status)) perDay[i]!.published++;
    else perDay[i]!.other++;
  }
  return {
    published: published.length,
    today: published.filter((e) => lisbonDay(new Date(e.at)) === today).length,
    attempts: entries.length,
    successRate: entries.length ? Math.round((published.length / entries.length) * 100) : null,
    joined: state.joins.filter((j) => j.status === "joined" || j.status === "requested").length,
    groups: state.groups.length,
    runs: allRuns(state).filter((r) => r.entries.length).length,
    perDay,
  };
}

// ---------------------------------------------------------------------------
// Estado guardado (no browser)
// ---------------------------------------------------------------------------

export interface FastState {
  ads: FastAd[];
  /** O separador aberto: um anúncio, ou null para «Novo anúncio». */
  selectedAdId: string | null;
  groups: FastGroup[];
  groupsReadAt: string | null;
  excluded: string[];
  /** A execução em curso de cada anúncio. */
  runs: Record<string, FastRun>;
  history: FastRun[];
  joins: FastJoin[];
  joinKeywords: string;
  joinMax: number;
  schedules: FastSchedule[];
}

export const DEFAULT_BATCH = 5;

export const EMPTY_FAST_STATE: FastState = {
  ads: [],
  selectedAdId: null,
  groups: [],
  groupsReadAt: null,
  excluded: [],
  runs: {},
  history: [],
  joins: [],
  joinKeywords: "",
  joinMax: 5,
  schedules: [],
};

/** Até onde o histórico guarda execuções e adesões. */
export const HISTORY_LIMIT = 200;
export const JOINS_LIMIT = 1000;

const str = (v: unknown, max = 500): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const STATUSES = new Set<string>(Object.keys(FAST_STATUS_LABEL));

function cleanFilters(raw: unknown, fallback: FastFilters = DEFAULT_FAST_FILTERS): FastFilters {
  const f = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pick = (k: keyof FastFilters) => (typeof f[k] === "boolean" ? (f[k] as boolean) : fallback[k]);
  return { dedicated: pick("dedicated"), general: pick("general"), untyped: pick("untyped"), classic: pick("classic"), parts: pick("parts") };
}

function cleanBatch(v: unknown, fallback = DEFAULT_BATCH): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 ? Math.min(MAX_BATCH, Math.floor(n)) : fallback;
}

function cleanAd(raw: unknown, legacy: { filters: FastFilters; batch: number }): FastAd | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const id = str(r.id, 80);
  const url = str(r.url, 1000);
  const name = str(r.name, 200);
  if (!id || !url || !name || !isFacebookUrl(url)) return null;
  const price = typeof r.price === "number" && Number.isFinite(r.price) && r.price > 0 ? r.price : null;
  return {
    id,
    url,
    name,
    price,
    type: r.type === "motorcycle" ? "motorcycle" : "car",
    createdAt: str(r.createdAt, 40) ?? new Date(0).toISOString(),
    filters: cleanFilters(r.filters, legacy.filters),
    batchSize: cleanBatch(r.batchSize, legacy.batch),
  };
}

function cleanGroup(raw: unknown): FastGroup | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const key = str(r.key, 220);
  const name = str(r.name, 300);
  if (!key || !name) return null;
  const url = str(r.url, 500);
  return { key, name, url: url && isFacebookUrl(url) ? url : null };
}

function cleanEntry(raw: unknown): FastEntry | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const groupKey = str(r.groupKey, 220);
  const groupName = str(r.groupName, 300);
  if (!groupKey || !groupName || typeof r.status !== "string" || !STATUSES.has(r.status)) return null;
  const groupUrl = str(r.groupUrl, 500);
  const postUrl = str(r.postUrl, 500);
  return {
    groupKey,
    groupName,
    groupUrl: groupUrl && isFacebookUrl(groupUrl) ? groupUrl : null,
    status: r.status as FastStatus,
    reason: str(r.reason, 1000) ?? "",
    ...(postUrl && isFacebookUrl(postUrl) ? { postUrl } : {}),
    at: str(r.at, 40) ?? new Date(0).toISOString(),
  };
}

function cleanRun(raw: unknown): FastRun | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const id = str(r.id, 80);
  const adId = str(r.adId, 80);
  const adName = str(r.adName, 200);
  const adUrl = str(r.adUrl, 1000);
  const startedAt = str(r.startedAt, 40);
  if (!id || !adId || !adName || !adUrl || !startedAt) return null;
  return {
    id,
    number: typeof r.number === "number" && r.number > 0 ? Math.floor(r.number) : 1,
    adId,
    adName,
    adUrl,
    adType: r.adType === "motorcycle" ? "motorcycle" : "car",
    startedAt,
    endedAt: str(r.endedAt, 40),
    entries: (Array.isArray(r.entries) ? r.entries : []).map(cleanEntry).filter((e): e is FastEntry => !!e),
  };
}

function cleanJoin(raw: unknown): FastJoin | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const key = str(r.key, 220);
  const name = str(r.name, 300);
  const url = str(r.url, 500);
  if (!key || !name || !url || !isFacebookUrl(url) || typeof r.status !== "string" || !JOIN_STATUSES.has(r.status)) return null;
  return {
    key,
    name,
    url,
    query: str(r.query, 80) ?? "",
    status: r.status as FbJoinStatus,
    reason: str(r.reason, 1000) ?? "",
    at: str(r.at, 40) ?? new Date(0).toISOString(),
  };
}

function cleanSchedule(raw: unknown, adIds: ReadonlySet<string>): FastSchedule | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const id = str(r.id, 80);
  const at = typeof r.at === "string" && isValidTime(r.at) ? r.at : null;
  const weekdays = [...new Set((Array.isArray(r.weekdays) ? r.weekdays : []).filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))];
  const kind = r.kind === "join" ? "join" : r.kind === "share" ? "share" : null;
  const adId = str(r.adId, 80);
  if (!id || !/^[0-9a-f-]{36}$/i.test(id) || !at || !weekdays.length || !kind) return null;
  if (kind === "share" && (!adId || !adIds.has(adId))) return null;
  return { id, kind, adId: kind === "share" ? adId : null, at, weekdays, enabled: r.enabled !== false, lastRunAt: str(r.lastRunAt, 40) };
}

/** Lê o estado guardado, deitando fora o que não se reconhece; traz a versão anterior (uma só execução, filtros gerais). */
export function parseFastState(json: string | null): FastState {
  if (!json) return EMPTY_FAST_STATE;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(json);
  } catch {
    return EMPTY_FAST_STATE;
  }
  if (!raw || typeof raw !== "object") return EMPTY_FAST_STATE;
  const legacy = { filters: cleanFilters(raw.filters), batch: cleanBatch(raw.batchSize) };
  const ads = (Array.isArray(raw.ads) ? raw.ads : []).map((a) => cleanAd(a, legacy)).filter((a): a is FastAd => !!a);
  const adIds = new Set(ads.map((a) => a.id));
  const runs: Record<string, FastRun> = {};
  const rawRuns = raw.runs && typeof raw.runs === "object" ? Object.values(raw.runs as Record<string, unknown>) : [];
  for (const r of [...rawRuns, raw.current].map(cleanRun)) if (r && adIds.has(r.adId) && !runs[r.adId]) runs[r.adId] = r;
  const selected = str(raw.selectedAdId, 80);
  const joinMax = Number(raw.joinMax);
  return {
    ads,
    selectedAdId: selected && adIds.has(selected) ? selected : (ads[0]?.id ?? null),
    groups: (Array.isArray(raw.groups) ? raw.groups : []).map(cleanGroup).filter((g): g is FastGroup => !!g),
    groupsReadAt: str(raw.groupsReadAt, 40),
    excluded: (Array.isArray(raw.excluded) ? raw.excluded : []).filter((k): k is string => typeof k === "string").slice(0, 5000),
    runs,
    history: (Array.isArray(raw.history) ? raw.history : [])
      .map(cleanRun)
      .filter((r): r is FastRun => !!r)
      .slice(0, HISTORY_LIMIT),
    joins: (Array.isArray(raw.joins) ? raw.joins : []).map(cleanJoin).filter((j): j is FastJoin => !!j).slice(0, JOINS_LIMIT),
    joinKeywords: str(raw.joinKeywords, 500) ?? "",
    joinMax: Number.isFinite(joinMax) && joinMax >= 1 ? Math.min(50, Math.floor(joinMax)) : EMPTY_FAST_STATE.joinMax,
    schedules: (Array.isArray(raw.schedules) ? raw.schedules : [])
      .map((x) => cleanSchedule(x, adIds))
      .filter((x): x is FastSchedule => !!x)
      .slice(0, 50),
  };
}

/** Fecha a execução em curso do anúncio e põe-na no topo do histórico (uma execução vazia só se apaga). */
export function archiveRun(state: FastState, adId: string, now: Date): FastState {
  const cur = state.runs[adId];
  if (!cur) return state;
  const runs = { ...state.runs };
  delete runs[adId];
  if (!cur.entries.length) return { ...state, runs };
  const closed: FastRun = { ...cur, endedAt: now.toISOString() };
  return { ...state, runs, history: [closed, ...state.history].slice(0, HISTORY_LIMIT) };
}

/** O número da próxima execução deste anúncio (cada anúncio conta as suas). */
export function nextRunNumber(state: Pick<FastState, "runs" | "history">, adId: string): number {
  return allRuns(state)
    .filter((r) => r.adId === adId)
    .reduce((n, r) => Math.max(n, r.number), 0) + 1;
}
