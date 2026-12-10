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
// Estado guardado (no browser)
// ---------------------------------------------------------------------------

export interface FastState {
  ads: FastAd[];
  selectedAdId: string | null;
  groups: FastGroup[];
  groupsReadAt: string | null;
  excluded: string[];
  filters: FastFilters;
  batchSize: number;
  current: FastRun | null;
  history: FastRun[];
}

export const EMPTY_FAST_STATE: FastState = {
  ads: [],
  selectedAdId: null,
  groups: [],
  groupsReadAt: null,
  excluded: [],
  filters: DEFAULT_FAST_FILTERS,
  batchSize: 5,
  current: null,
  history: [],
};

/** Até onde o histórico guarda execuções. */
export const HISTORY_LIMIT = 100;

const str = (v: unknown, max = 500): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const STATUSES = new Set<string>(Object.keys(FAST_STATUS_LABEL));

function cleanAd(raw: unknown): FastAd | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const id = str(r.id, 80);
  const url = str(r.url, 1000);
  const name = str(r.name, 200);
  if (!id || !url || !name || !isFacebookUrl(url)) return null;
  const price = typeof r.price === "number" && Number.isFinite(r.price) && r.price > 0 ? r.price : null;
  return { id, url, name, price, type: r.type === "motorcycle" ? "motorcycle" : "car", createdAt: str(r.createdAt, 40) ?? new Date(0).toISOString() };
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

/** Lê o estado guardado, deitando fora o que não se reconhece (versões antigas, edições à mão). */
export function parseFastState(json: string | null): FastState {
  if (!json) return EMPTY_FAST_STATE;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(json);
  } catch {
    return EMPTY_FAST_STATE;
  }
  if (!raw || typeof raw !== "object") return EMPTY_FAST_STATE;
  const ads = (Array.isArray(raw.ads) ? raw.ads : []).map(cleanAd).filter((a): a is FastAd => !!a);
  const f = (raw.filters ?? {}) as Record<string, unknown>;
  const filters: FastFilters = {
    dedicated: typeof f.dedicated === "boolean" ? f.dedicated : DEFAULT_FAST_FILTERS.dedicated,
    general: typeof f.general === "boolean" ? f.general : DEFAULT_FAST_FILTERS.general,
    untyped: typeof f.untyped === "boolean" ? f.untyped : DEFAULT_FAST_FILTERS.untyped,
    classic: typeof f.classic === "boolean" ? f.classic : DEFAULT_FAST_FILTERS.classic,
    parts: typeof f.parts === "boolean" ? f.parts : DEFAULT_FAST_FILTERS.parts,
  };
  const selected = str(raw.selectedAdId, 80);
  const batch = Number(raw.batchSize);
  return {
    ads,
    selectedAdId: selected && ads.some((a) => a.id === selected) ? selected : null,
    groups: (Array.isArray(raw.groups) ? raw.groups : []).map(cleanGroup).filter((g): g is FastGroup => !!g),
    groupsReadAt: str(raw.groupsReadAt, 40),
    excluded: (Array.isArray(raw.excluded) ? raw.excluded : []).filter((k): k is string => typeof k === "string").slice(0, 5000),
    filters,
    batchSize: Number.isFinite(batch) ? Math.max(1, Math.min(MAX_BATCH, Math.floor(batch))) : EMPTY_FAST_STATE.batchSize,
    current: cleanRun(raw.current),
    history: (Array.isArray(raw.history) ? raw.history : [])
      .map(cleanRun)
      .filter((r): r is FastRun => !!r)
      .slice(0, HISTORY_LIMIT),
  };
}

/** Fecha a execução em curso e põe-na no topo do histórico (nada a fazer se não tiver grupos). */
export function archiveCurrent(state: FastState, now: Date): FastState {
  const cur = state.current;
  if (!cur) return state;
  if (!cur.entries.length) return { ...state, current: null };
  const closed: FastRun = { ...cur, endedAt: now.toISOString() };
  return { ...state, current: null, history: [closed, ...state.history].slice(0, HISTORY_LIMIT) };
}

/** O número da próxima execução (continua a contagem do histórico). */
export function nextRunNumber(state: Pick<FastState, "current" | "history">): number {
  const all = [state.current, ...state.history].filter((r): r is FastRun => !!r);
  return all.reduce((n, r) => Math.max(n, r.number), 0) + 1;
}
