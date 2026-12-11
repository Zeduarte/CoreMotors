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
import {
  groupCategory,
  isFacebookUrl,
  manualGroupKey,
  normalizeName,
  type ShareResultStatus,
} from "@/lib/fb-shares";
import {
  JOIN_DONE,
  isValidTime,
  pickJoinCandidates,
  type FoundGroup,
} from "@/lib/fb-discovery";
import type { FbJoinStatus } from "@/lib/supabase/database.types";

export type FastVehicleType = "car" | "motorcycle";

/** O tipo do grupo, pelo nome. */
export type FastGroupKind =
  | "car"
  | "moto"
  | "both"
  | "general"
  | "untyped"
  | "classic"
  | "parts"
  | "other";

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
export function isFastEligible(
  kind: FastGroupKind,
  type: FastVehicleType,
  filters: FastFilters,
): boolean {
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
  /** «nome:<nome normalizado>»: o grupo é reconhecido pelo nome que a janela de partilha mostra. */
  key: string;
  name: string;
  url: string | null;
  privacy?: "public" | "private" | null;
  /** O tipo escolhido à mão (null = o que o nome sugere). */
  kind?: FastGroupKind | null;
  addedAt?: string;
}

/** A chave de um grupo no Fast: o nome, sem acentos nem maiúsculas. */
export function fastGroupKey(name: string): string {
  return manualGroupKey(name);
}

/** O tipo do grupo: o escolhido à mão, senão o que o nome sugere. */
export function effectiveKind(
  g: Pick<FastGroup, "name" | "kind">,
): FastGroupKind {
  return g.kind ?? fastGroupKind(g.name);
}

/** Os grupos de uma conta do Facebook (pela ordem em que apareceram na janela de partilha). */
export interface FastAccount {
  id: string;
  groups: FastGroup[];
  excluded: string[];
  readAt: string | null;
}

export function emptyAccount(id: string): FastAccount {
  return { id, groups: [], excluded: [], readAt: null };
}

/**
 * Junta à lista da conta os grupos lidos na janela de partilha: os novos vão
 * para o fim (a ordem que já existe nunca muda); os que já lá estavam só
 * atualizam o link e se é público ou privado.
 */
export function mergePickerGroups(
  existing: readonly FastGroup[],
  incoming: readonly {
    name: string;
    url?: string | null;
    privacy?: "public" | "private" | null;
  }[],
  now: Date,
): { groups: FastGroup[]; added: number } {
  const byKey = new Map(existing.map((g) => [g.key, g] as const));
  const out = existing.map((g) => ({ ...g }));
  let added = 0;
  for (const raw of incoming) {
    const name = String(raw?.name ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (name.length < 2 || name.length > 200) continue;
    const key = fastGroupKey(name);
    const url = raw.url && isFacebookUrl(raw.url) ? raw.url : null;
    const privacy =
      raw.privacy === "public" || raw.privacy === "private"
        ? raw.privacy
        : null;
    const cur = byKey.get(key);
    if (cur) {
      const i = out.findIndex((g) => g.key === key);
      out[i] = {
        ...out[i]!,
        url: url ?? out[i]!.url,
        privacy: privacy ?? out[i]!.privacy ?? null,
      };
      continue;
    }
    const g: FastGroup = {
      key,
      name,
      url,
      privacy,
      kind: null,
      addedAt: now.toISOString(),
    };
    byKey.set(key, g);
    out.push(g);
    added++;
  }
  return { groups: out, added };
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
  /** A conta (perfil do Fast) a que o anúncio pertence. */
  profileId: string;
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
  /** A conta do Facebook da execução (os grupos são dela). */
  fbUserId: string | null;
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
  for (const e of run?.entries ?? [])
    if (isDone(e.status)) keys.add(e.groupKey);
  return keys;
}

/** Os grupos que servem a este anúncio, pela ordem da lista, sem os excluídos à mão. */
export function eligibleGroups<G extends FastGroup>(
  groups: readonly G[],
  type: FastVehicleType,
  filters: FastFilters,
  excluded: ReadonlySet<string>,
): G[] {
  return groups.filter(
    (g) =>
      !excluded.has(g.key) && isFastEligible(effectiveKind(g), type, filters),
  );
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
export function shouldStop(
  result: { status: FastStatus; stop: boolean },
  previous: FastStatus | null,
): boolean {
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
  /** O id da linha no servidor. */
  id?: string;
  key: string;
  name: string;
  url: string;
  query: string;
  status: FbJoinStatus;
  reason: string;
  at: string;
  /** A conta do Facebook que tentou aderir. */
  fbUserId?: string | null;
}

const JOIN_STATUSES = new Set<string>([
  "joined",
  "requested",
  "questions",
  "member",
  "limited",
  "failed",
]);

/** Os grupos da pesquisa a tentar: não tratados antes, nem já na lista da conta, com a palavra-chave no nome. */
export function fastJoinCandidates(
  found: readonly FoundGroup[],
  query: string,
  joins: readonly Pick<FastJoin, "key" | "status">[],
  groups: readonly Pick<FastGroup, "key">[],
): FoundGroup[] {
  // Os grupos da conta são reconhecidos pelo nome; as adesões, pelo id do grupo.
  const known = new Set<string>(groups.map((g) => g.key));
  const skip = new Set<string>();
  for (const j of joins) if (JOIN_DONE.includes(j.status)) skip.add(j.key);
  return pickJoinCandidates(
    found.filter((g) => !known.has(fastGroupKey(g.name))),
    { keywords: [query], skipKeys: skip },
  );
}

/** Um grupo onde entrou (ou já era membro) passa a poder receber partilhas. */
export function addJoinedGroup(
  groups: readonly FastGroup[],
  join: Pick<FastJoin, "key" | "name" | "url" | "status">,
): FastGroup[] {
  if (join.status !== "joined" && join.status !== "member") return [...groups];
  return mergePickerGroups(
    groups,
    [{ name: join.name, url: join.url }],
    new Date(),
  ).groups;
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
  /** Quantos grupos (partilhar) ou adesões (aderir) faz de cada vez que corre. */
  limit: number;
  /** A conta (perfil do Fast) em que corre. */
  profileId: string;
}

/** O que a extensão precisa de cada horário (ela só abre a página à hora certa). */
export function schedulesForExtension(
  list: readonly FastSchedule[],
): { id: string; at: string; weekdays: number[]; enabled: boolean }[] {
  return list.map(({ id, at, weekdays, enabled }) => ({
    id,
    at,
    weekdays,
    enabled,
  }));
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

export function adStats(
  state: FastState,
  ad: FastAd,
  account: FastAccount,
): AdStats {
  const runs = allRuns(state).filter((r) => r.adId === ad.id);
  const entries = runs.flatMap((r) => r.entries);
  const reached = new Set(
    entries.filter((e) => PUBLISHED.includes(e.status)).map((e) => e.groupKey),
  );
  return {
    attempts: entries.length,
    published: entries.filter((e) => PUBLISHED.includes(e.status)).length,
    pending: entries.filter((e) => e.status === "pending").length,
    failed: entries.filter(
      (e) => !PUBLISHED.includes(e.status) && e.status !== "uncertain",
    ).length,
    reached: reached.size,
    eligible: eligibleGroups(
      account.groups,
      ad.type,
      ad.filters,
      new Set(account.excluded),
    ).length,
    runs: runs.filter((r) => r.entries.length).length,
  };
}

/** «AAAA-MM-DD» em Lisboa. */
export function lisbonDay(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Lisbon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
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

export function overview(
  state: FastState,
  account: FastAccount,
  now: Date,
  days = 14,
): Overview {
  const entries = allRuns(state).flatMap((r) => r.entries);
  const published = entries.filter((e) => PUBLISHED.includes(e.status));
  const today = lisbonDay(now);
  const perDay: Overview["perDay"] = [];
  const index = new Map<string, number>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86_400_000);
    const key = lisbonDay(d);
    index.set(key, perDay.length);
    perDay.push({
      day: key,
      label: `${key.slice(8, 10)}/${key.slice(5, 7)}`,
      published: 0,
      other: 0,
    });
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
    successRate: entries.length
      ? Math.round((published.length / entries.length) * 100)
      : null,
    joined: state.joins.filter(
      (j) => j.status === "joined" || j.status === "requested",
    ).length,
    groups: account.groups.length,
    runs: allRuns(state).filter((r) => r.entries.length).length,
    perDay,
  };
}

// ---------------------------------------------------------------------------
// Estado guardado (no browser)
// ---------------------------------------------------------------------------

/**
 * Uma conta do Facebook no Fast: tem os seus anúncios, grupos e horários.
 * O email serve só para a reconhecer; a palavra-passe (se guardada) fica só na
 * extensão Fast, nunca aqui.
 */
export interface FastProfile {
  id: string;
  label: string;
  email: string;
  /** O nome da conta como aparece no Facebook (na lista «Iniciar sessão no Facebook»). */
  fbName: string;
  /** O id da conta do Facebook, conhecido depois da primeira vez que entra. */
  fbUserId: string | null;
  createdAt: string;
  /** Procurar e aderir: as palavras-chave e quantas adesões de cada vez (de cada conta). */
  joinKeywords: string;
  joinMax: number;
}

export interface FastState {
  profiles: FastProfile[];
  selectedProfileId: string | null;
  ads: FastAd[];
  /** O separador aberto: um anúncio, ou null para «Novo anúncio». */
  selectedAdId: string | null;
  /** Os grupos de cada conta do Facebook (por id da conta). */
  accounts: Record<string, FastAccount>;
  /** A última conta do Facebook vista neste browser. */
  lastFbUserId: string | null;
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
  profiles: [],
  selectedProfileId: null,
  ads: [],
  selectedAdId: null,
  accounts: {},
  lastFbUserId: null,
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

const str = (v: unknown, max = 500): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
const STATUSES = new Set<string>(Object.keys(FAST_STATUS_LABEL));

function cleanFilters(
  raw: unknown,
  fallback: FastFilters = DEFAULT_FAST_FILTERS,
): FastFilters {
  const f = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const pick = (k: keyof FastFilters) =>
    typeof f[k] === "boolean" ? (f[k] as boolean) : fallback[k];
  return {
    dedicated: pick("dedicated"),
    general: pick("general"),
    untyped: pick("untyped"),
    classic: pick("classic"),
    parts: pick("parts"),
  };
}

function cleanBatch(v: unknown, fallback = DEFAULT_BATCH): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1
    ? Math.min(MAX_BATCH, Math.floor(n))
    : fallback;
}

function cleanAd(
  raw: unknown,
  legacy: { filters: FastFilters; batch: number },
): FastAd | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const id = str(r.id, 80);
  const url = str(r.url, 1000);
  const name = str(r.name, 200);
  if (!id || !url || !name || !isFacebookUrl(url)) return null;
  const price =
    typeof r.price === "number" && Number.isFinite(r.price) && r.price > 0
      ? r.price
      : null;
  return {
    id,
    url,
    name,
    price,
    type: r.type === "motorcycle" ? "motorcycle" : "car",
    createdAt: str(r.createdAt, 40) ?? new Date(0).toISOString(),
    filters: cleanFilters(r.filters, legacy.filters),
    batchSize: cleanBatch(r.batchSize, legacy.batch),
    profileId: str(r.profileId, 80) ?? "",
  };
}

const KINDS = new Set<string>(Object.keys(FAST_KIND_LABEL));

function cleanGroup(raw: unknown): FastGroup | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const name = str(r.name, 300);
  if (!name) return null;
  const url = str(r.url, 500);
  return {
    key: fastGroupKey(name),
    name,
    url: url && isFacebookUrl(url) ? url : null,
    privacy:
      r.privacy === "public" || r.privacy === "private" ? r.privacy : null,
    kind:
      typeof r.kind === "string" && KINDS.has(r.kind)
        ? (r.kind as FastGroupKind)
        : null,
    addedAt: str(r.addedAt, 40) ?? undefined,
  };
}

function cleanAccount(id: string, raw: unknown): FastAccount | null {
  const r = raw as Record<string, unknown> | null;
  if (!/^\d{1,30}$/.test(id) || !r || typeof r !== "object") return null;
  const seen = new Set<string>();
  const groups: FastGroup[] = [];
  for (const g of (Array.isArray(r.groups) ? r.groups : []).map(cleanGroup)) {
    if (!g || seen.has(g.key)) continue;
    seen.add(g.key);
    groups.push(g);
    if (groups.length >= 3000) break;
  }
  return {
    id,
    groups,
    excluded: (Array.isArray(r.excluded) ? r.excluded : [])
      .filter((k): k is string => typeof k === "string")
      .slice(0, 5000),
    readAt: str(r.readAt, 40),
  };
}

function cleanEntry(raw: unknown): FastEntry | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const groupKey = str(r.groupKey, 220);
  const groupName = str(r.groupName, 300);
  if (
    !groupKey ||
    !groupName ||
    typeof r.status !== "string" ||
    !STATUSES.has(r.status)
  )
    return null;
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
    number:
      typeof r.number === "number" && r.number > 0 ? Math.floor(r.number) : 1,
    adId,
    adName,
    adUrl,
    adType: r.adType === "motorcycle" ? "motorcycle" : "car",
    fbUserId:
      typeof r.fbUserId === "string" && /^\d{1,30}$/.test(r.fbUserId)
        ? r.fbUserId
        : null,
    startedAt,
    endedAt: str(r.endedAt, 40),
    entries: (Array.isArray(r.entries) ? r.entries : [])
      .map(cleanEntry)
      .filter((e): e is FastEntry => !!e),
  };
}

function cleanJoin(raw: unknown): FastJoin | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const key = str(r.key, 220);
  const name = str(r.name, 300);
  const url = str(r.url, 500);
  if (
    !key ||
    !name ||
    !url ||
    !isFacebookUrl(url) ||
    typeof r.status !== "string" ||
    !JOIN_STATUSES.has(r.status)
  )
    return null;
  const id = str(r.id, 80);
  return {
    ...(id && /^[0-9a-f-]{36}$/i.test(id) ? { id } : {}),
    key,
    name,
    url,
    query: str(r.query, 80) ?? "",
    status: r.status as FbJoinStatus,
    reason: str(r.reason, 1000) ?? "",
    at: str(r.at, 40) ?? new Date(0).toISOString(),
    fbUserId: fbId(r.fbUserId),
  };
}

const fbId = (v: unknown): string | null =>
  typeof v === "string" && /^\d{1,30}$/.test(v) ? v : null;

const UUID = /^[0-9a-f-]{36}$/i;

/** O perfil criado para os dados de antes das contas (id fixo: o estado é lido de novo a cada visita). */
export const DEFAULT_PROFILE_ID = "00000000-0000-4000-8000-000000000001";

function cleanJoinMax(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 ? Math.min(50, Math.floor(n)) : 5;
}

function cleanProfile(raw: unknown): FastProfile | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const id = str(r.id, 80);
  if (!id || !UUID.test(id)) return null;
  return {
    id,
    label: str(r.label, 60) ?? "Conta",
    email: str(r.email, 200) ?? "",
    fbName: str(r.fbName, 100) ?? "",
    fbUserId: fbId(r.fbUserId),
    createdAt: str(r.createdAt, 40) ?? new Date(0).toISOString(),
    joinKeywords: str(r.joinKeywords, 500) ?? "",
    joinMax: cleanJoinMax(r.joinMax),
  };
}

function cleanSchedule(
  raw: unknown,
  adProfile: ReadonlyMap<string, string>,
  profileIds: ReadonlySet<string>,
  fallbackProfile: string | null,
): FastSchedule | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  const id = str(r.id, 80);
  const at = typeof r.at === "string" && isValidTime(r.at) ? r.at : null;
  const weekdays = [
    ...new Set(
      (Array.isArray(r.weekdays) ? r.weekdays : []).filter(
        (d): d is number => Number.isInteger(d) && d >= 0 && d <= 6,
      ),
    ),
  ];
  const kind = r.kind === "join" ? "join" : r.kind === "share" ? "share" : null;
  const adId = str(r.adId, 80);
  if (!id || !/^[0-9a-f-]{36}$/i.test(id) || !at || !weekdays.length || !kind)
    return null;
  if (kind === "share" && (!adId || !adProfile.has(adId))) return null;
  const own = str(r.profileId, 80);
  const profileId =
    kind === "share"
      ? adProfile.get(adId!)!
      : own && profileIds.has(own)
        ? own
        : fallbackProfile;
  if (!profileId) return null;
  const limit = Number(r.limit);
  return {
    id,
    kind,
    adId: kind === "share" ? adId : null,
    at,
    weekdays,
    enabled: r.enabled !== false,
    lastRunAt: str(r.lastRunAt, 40),
    limit:
      Number.isFinite(limit) && limit >= 1
        ? Math.min(MAX_BATCH, Math.floor(limit))
        : DEFAULT_BATCH,
    profileId,
  };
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
  const legacy = {
    filters: cleanFilters(raw.filters),
    batch: cleanBatch(raw.batchSize),
  };
  let ads = (Array.isArray(raw.ads) ? raw.ads : [])
    .map((a) => cleanAd(a, legacy))
    .filter((a): a is FastAd => !!a);
  const accounts = Object.fromEntries(
    Object.entries(
      raw.accounts && typeof raw.accounts === "object"
        ? (raw.accounts as Record<string, unknown>)
        : {},
    )
      .map(([id, a]) => [id, cleanAccount(id, a)] as const)
      .filter((e): e is readonly [string, FastAccount] => !!e[1]),
  );
  const lastFbUserId = fbId(raw.lastFbUserId);

  // As contas: sem nenhuma (versão anterior), os dados que houver ficam numa «Conta principal».
  const profiles: FastProfile[] = [];
  const usedFb = new Set<string>();
  for (const p of (Array.isArray(raw.profiles) ? raw.profiles : []).map(
    cleanProfile,
  )) {
    if (!p || profiles.some((x) => x.id === p.id)) continue;
    if (p.fbUserId && usedFb.has(p.fbUserId)) p.fbUserId = null;
    if (p.fbUserId) usedFb.add(p.fbUserId);
    profiles.push(p);
    if (profiles.length >= 30) break;
  }
  if (!profiles.length && (ads.length || Object.keys(accounts).length)) {
    const only = Object.keys(accounts);
    profiles.push({
      id: DEFAULT_PROFILE_ID,
      label: "Conta principal",
      email: "",
      fbName: "",
      fbUserId: lastFbUserId ?? (only.length === 1 ? only[0]! : null),
      createdAt: new Date(0).toISOString(),
      joinKeywords: str(raw.joinKeywords, 500) ?? "",
      joinMax: cleanJoinMax(raw.joinMax),
    });
  }
  const profileIds = new Set(profiles.map((p) => p.id));
  const firstProfile = profiles[0]?.id ?? null;
  ads = firstProfile
    ? ads.map((a) =>
        profileIds.has(a.profileId) ? a : { ...a, profileId: firstProfile },
      )
    : [];
  const adIds = new Set(ads.map((a) => a.id));
  const adProfile = new Map(ads.map((a) => [a.id, a.profileId]));
  const legacyFb =
    profiles.length === 1 ? (profiles[0]!.fbUserId ?? lastFbUserId) : null;
  const runs: Record<string, FastRun> = {};
  const rawRuns =
    raw.runs && typeof raw.runs === "object"
      ? Object.values(raw.runs as Record<string, unknown>)
      : [];
  for (const r of [...rawRuns, raw.current].map(cleanRun))
    if (r && adIds.has(r.adId) && !runs[r.adId]) runs[r.adId] = r;
  const selected = str(raw.selectedAdId, 80);
  const selectedProfile = str(raw.selectedProfileId, 80);
  const joinMax = Number(raw.joinMax);
  return {
    profiles,
    selectedProfileId:
      selectedProfile && profileIds.has(selectedProfile)
        ? selectedProfile
        : firstProfile,
    ads,
    selectedAdId:
      selected && adIds.has(selected) ? selected : (ads[0]?.id ?? null),
    // Os grupos da versão anterior (lidos de «Os teus grupos», sem conta) não passam:
    // a lista é agora a da janela de partilha, de cada conta.
    accounts,
    lastFbUserId,
    runs,
    history: (Array.isArray(raw.history) ? raw.history : [])
      .map(cleanRun)
      .filter((r): r is FastRun => !!r)
      .slice(0, HISTORY_LIMIT),
    joins: (Array.isArray(raw.joins) ? raw.joins : [])
      .map(cleanJoin)
      .filter((j): j is FastJoin => !!j)
      .map((j) => (j.fbUserId || !legacyFb ? j : { ...j, fbUserId: legacyFb }))
      .slice(0, JOINS_LIMIT),
    joinKeywords: str(raw.joinKeywords, 500) ?? "",
    joinMax:
      Number.isFinite(joinMax) && joinMax >= 1
        ? Math.min(50, Math.floor(joinMax))
        : EMPTY_FAST_STATE.joinMax,
    schedules: (Array.isArray(raw.schedules) ? raw.schedules : [])
      .map((x) => cleanSchedule(x, adProfile, profileIds, firstProfile))
      .filter((x): x is FastSchedule => !!x)
      .slice(0, 50),
  };
}

/** Fecha a execução em curso do anúncio e põe-na no topo do histórico (uma execução vazia só se apaga). */
export function archiveRun(
  state: FastState,
  adId: string,
  now: Date,
): FastState {
  const cur = state.runs[adId];
  if (!cur) return state;
  const runs = { ...state.runs };
  delete runs[adId];
  if (!cur.entries.length) return { ...state, runs };
  const closed: FastRun = { ...cur, endedAt: now.toISOString() };
  return {
    ...state,
    runs,
    history: [closed, ...state.history].slice(0, HISTORY_LIMIT),
  };
}

/** Apaga uma execução terminada do histórico (a execução em curso não se apaga por aqui). */
export function deleteHistoryRun(state: FastState, runId: string): FastState {
  return { ...state, history: state.history.filter((r) => r.id !== runId) };
}

/** O número da próxima execução deste anúncio (cada anúncio conta as suas). */
export function nextRunNumber(
  state: Pick<FastState, "runs" | "history">,
  adId: string,
): number {
  return (
    allRuns(state)
      .filter((r) => r.adId === adId)
      .reduce((n, r) => Math.max(n, r.number), 0) + 1
  );
}

/** A conta (ou uma vazia, se ainda não tem grupos guardados). */
export function accountOf(
  state: Pick<FastState, "accounts">,
  id: string | null,
): FastAccount {
  return (id && state.accounts[id]) || emptyAccount(id ?? "");
}

/** Muda a conta `id` (criando-a se ainda não existir). */
export function updateAccount(
  state: FastState,
  id: string,
  fn: (a: FastAccount) => FastAccount,
): FastState {
  return {
    ...state,
    accounts: { ...state.accounts, [id]: fn(accountOf(state, id)) },
  };
}

/**
 * Para os horários: há grupos que servem ao anúncio, mas a execução em curso já
 * passou por todos? Então a próxima execução recomeça do início da lista.
 */
export function cycleFinished(
  account: FastAccount,
  ad: FastAd,
  run: Pick<FastRun, "entries"> | null,
): boolean {
  const eligible = eligibleGroups(
    account.groups,
    ad.type,
    ad.filters,
    new Set(account.excluded),
  );
  const done = doneKeys(run);
  return eligible.length > 0 && eligible.every((g) => done.has(g.key));
}

/** O último resultado de cada grupo para um anúncio (em todas as execuções). */
export function lastResultByGroup(
  state: Pick<FastState, "runs" | "history">,
  adId: string,
): Map<string, FastEntry> {
  const out = new Map<string, FastEntry>();
  for (const r of allRuns(state)) {
    if (r.adId !== adId) continue;
    for (const e of r.entries) {
      const cur = out.get(e.groupKey);
      if (!cur || e.at > cur.at) out.set(e.groupKey, e);
    }
  }
  return out;
}

/** Nome normalizado (para comparar o que a janela mostra com o que foi guardado). */
export const sameName = (a: string, b: string) =>
  normalizeName(a) === normalizeName(b);

// ---------------------------------------------------------------------------
// Contas (perfis): cada uma com os seus anúncios, grupos e horários
// ---------------------------------------------------------------------------

export function profileOf(
  state: Pick<FastState, "profiles">,
  id: string | null | undefined,
): FastProfile | null {
  return state.profiles.find((p) => p.id === id) ?? null;
}

/** O perfil que já usa esta conta do Facebook (outro que não `except`). */
export function profileWithFb(
  state: Pick<FastState, "profiles">,
  fbUserId: string,
  except?: string,
): FastProfile | null {
  return (
    state.profiles.find((p) => p.fbUserId === fbUserId && p.id !== except) ??
    null
  );
}

/** Associa o perfil à conta do Facebook onde entrou (se nenhum outro perfil a usar). */
export function bindProfile(
  state: FastState,
  profileId: string,
  fbUserId: string,
): FastState {
  if (profileWithFb(state, fbUserId, profileId)) return state;
  return {
    ...state,
    profiles: state.profiles.map((p) =>
      p.id === profileId ? { ...p, fbUserId } : p,
    ),
  };
}

/** Tira a conta: os anúncios dela, as execuções e os horários (os grupos ficam guardados pela conta do Facebook). */
export function removeProfile(state: FastState, profileId: string): FastState {
  const gone = new Set(
    state.ads.filter((a) => a.profileId === profileId).map((a) => a.id),
  );
  const profiles = state.profiles.filter((p) => p.id !== profileId);
  const runs = Object.fromEntries(
    Object.entries(state.runs).filter(([adId]) => !gone.has(adId)),
  );
  return {
    ...state,
    profiles,
    selectedProfileId:
      state.selectedProfileId === profileId
        ? (profiles[0]?.id ?? null)
        : state.selectedProfileId,
    ads: state.ads.filter((a) => !gone.has(a.id)),
    selectedAdId:
      state.selectedAdId && gone.has(state.selectedAdId)
        ? null
        : state.selectedAdId,
    runs,
    history: state.history.filter((r) => !gone.has(r.adId)),
    schedules: state.schedules.filter((x) => x.profileId !== profileId),
  };
}

/**
 * O estado visto de dentro de uma conta: só os anúncios, execuções, adesões e
 * horários dela. Serve para mostrar e analisar; as alterações fazem-se no estado todo.
 */
export function scopeToProfile(
  state: FastState,
  profileId: string | null,
): FastState {
  const p = profileOf(state, profileId);
  const ads = p ? state.ads.filter((a) => a.profileId === p.id) : [];
  const adIds = new Set(ads.map((a) => a.id));
  const mine = (r: FastRun) =>
    adIds.has(r.adId) ||
    (!!p?.fbUserId &&
      r.fbUserId === p.fbUserId &&
      !state.ads.some((a) => a.id === r.adId));
  const selectedAdId =
    state.selectedAdId === null
      ? null
      : adIds.has(state.selectedAdId)
        ? state.selectedAdId
        : (ads[0]?.id ?? null);
  return {
    ...state,
    joinKeywords: p?.joinKeywords ?? "",
    joinMax: p?.joinMax ?? 5,
    ads,
    selectedAdId,
    runs: Object.fromEntries(
      Object.entries(state.runs).filter(([adId]) => adIds.has(adId)),
    ),
    history: state.history.filter(mine),
    joins: p?.fbUserId
      ? state.joins.filter((j) => j.fbUserId === p.fbUserId)
      : [],
    schedules: p ? state.schedules.filter((x) => x.profileId === p.id) : [],
  };
}

/** Muda campos de uma conta. */
export function updateProfile(
  state: FastState,
  profileId: string,
  patch: Partial<Omit<FastProfile, "id">>,
): FastState {
  return {
    ...state,
    profiles: state.profiles.map((p) =>
      p.id === profileId ? { ...p, ...patch } : p,
    ),
  };
}
