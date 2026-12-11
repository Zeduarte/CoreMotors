/**
 * Partilhas → Fast no servidor (migração 0060).
 *
 * O painel continua a trabalhar com um `FastState` em memória; esta camada:
 *  - converte o estado nas linhas das tabelas `fb_fast_*` e de volta;
 *  - compara as linhas de antes e de depois de cada alteração e grava só as
 *    diferenças (nunca a lista toda), para vários perfis do Chrome poderem
 *    trabalhar ao mesmo tempo em contas diferentes sem se pisarem;
 *  - os grupos tratados numa execução são acrescentados com
 *    `fb_fast_append_entries` (sem reescrever os que lá estão).
 *
 * As partes puras (sem rede) estão em cima e têm testes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  EMPTY_FAST_STATE,
  parseFastState,
  type FastEntry,
  type FastGroup,
  type FastState,
} from "@/lib/fb-fast";

// ---------------------------------------------------------------------------
// Linhas
// ---------------------------------------------------------------------------

export interface AccountRow {
  id: string;
  label: string;
  email: string;
  fb_name: string;
  fb_user_id: string | null;
  position: number;
  groups_read_at: string | null;
  join_keywords: string;
  join_max: number;
  created_at: string;
}
export interface GroupRow {
  account_id: string;
  key: string;
  name: string;
  url: string | null;
  privacy: "public" | "private" | null;
  kind: string | null;
  position: number;
  excluded: boolean;
  added_at: string | null;
}
export interface AdRow {
  id: string;
  account_id: string;
  url: string;
  name: string;
  price: number | null;
  type: "car" | "motorcycle";
  filters: Record<string, boolean>;
  batch_size: number;
  created_at: string;
}
export interface RunRow {
  id: string;
  ad_id: string;
  account_id: string;
  number: number;
  ad_name: string;
  ad_url: string;
  ad_type: "car" | "motorcycle";
  fb_user_id: string | null;
  started_at: string;
  ended_at: string | null;
  entries: FastEntry[];
}
export interface JoinRow {
  id: string;
  account_id: string;
  key: string;
  name: string;
  url: string;
  query: string;
  status: string;
  reason: string;
  fb_user_id: string | null;
  at: string;
}
export interface ScheduleRow {
  id: string;
  account_id: string;
  kind: "share" | "join";
  ad_id: string | null;
  at: string;
  weekdays: number[];
  enabled: boolean;
  last_run_at: string | null;
  limit: number;
}

export interface FastRows {
  accounts: AccountRow[];
  groups: GroupRow[];
  ads: AdRow[];
  runs: RunRow[];
  joins: JoinRow[];
  schedules: ScheduleRow[];
}

export const EMPTY_ROWS: FastRows = {
  accounts: [],
  groups: [],
  ads: [],
  runs: [],
  joins: [],
  schedules: [],
};

/** O que fica só neste browser (o que está aberto no ecrã). */
export interface FastPrefs {
  selectedProfileId: string | null;
  selectedAdId: string | null;
  lastFbUserId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string =>
  typeof v === "string" && UUID.test(v);

/** O estado nas linhas das tabelas. O que não tem lugar lá (grupos de uma conta do Facebook sem conta no Fast…) fica de fora. */
export function rowsFromState(state: FastState): FastRows {
  const accounts: AccountRow[] = state.profiles.map((p, i) => ({
    id: p.id,
    label: p.label,
    email: p.email,
    fb_name: p.fbName,
    fb_user_id: p.fbUserId,
    position: i,
    groups_read_at: (p.fbUserId && state.accounts[p.fbUserId]?.readAt) || null,
    join_keywords: p.joinKeywords,
    join_max: p.joinMax,
    created_at: p.createdAt,
  }));
  const profileByFb = new Map(
    state.profiles
      .filter((p) => p.fbUserId)
      .map((p) => [p.fbUserId!, p.id] as const),
  );
  const groups: GroupRow[] = [];
  for (const p of state.profiles) {
    const acc = p.fbUserId ? state.accounts[p.fbUserId] : undefined;
    if (!acc) continue;
    const excluded = new Set(acc.excluded);
    acc.groups.forEach((g, i) =>
      groups.push({
        account_id: p.id,
        key: g.key,
        name: g.name,
        url: g.url,
        privacy: g.privacy ?? null,
        kind: g.kind ?? null,
        position: i + 1,
        excluded: excluded.has(g.key),
        added_at: g.addedAt ?? null,
      }),
    );
  }
  const profileIds = new Set(state.profiles.map((p) => p.id));
  const adsOk = state.ads.filter(
    (a) => profileIds.has(a.profileId) && isUuid(a.id),
  );
  const ads: AdRow[] = adsOk.map((a) => ({
    id: a.id,
    account_id: a.profileId,
    url: a.url,
    name: a.name,
    price: a.price,
    type: a.type,
    filters: { ...a.filters },
    batch_size: a.batchSize,
    created_at: a.createdAt,
  }));
  const adAccount = new Map(adsOk.map((a) => [a.id, a.profileId] as const));
  const runs: RunRow[] = [];
  for (const r of [...Object.values(state.runs), ...state.history]) {
    const account = adAccount.get(r.adId);
    if (!account || !isUuid(r.id)) continue;
    runs.push({
      id: r.id,
      ad_id: r.adId,
      account_id: account,
      number: r.number,
      ad_name: r.adName,
      ad_url: r.adUrl,
      ad_type: r.adType,
      fb_user_id: r.fbUserId,
      started_at: r.startedAt,
      ended_at: r.endedAt,
      entries: r.entries,
    });
  }
  const joins: JoinRow[] = [];
  for (const j of state.joins) {
    const account = j.fbUserId ? profileByFb.get(j.fbUserId) : undefined;
    if (!account || !isUuid(j.id)) continue;
    joins.push({
      id: j.id,
      account_id: account,
      key: j.key,
      name: j.name,
      url: j.url,
      query: j.query,
      status: j.status,
      reason: j.reason,
      fb_user_id: j.fbUserId ?? null,
      at: j.at,
    });
  }
  const schedules: ScheduleRow[] = state.schedules
    .filter(
      (x) =>
        profileIds.has(x.profileId) &&
        isUuid(x.id) &&
        (x.kind === "join" || (x.adId && adAccount.has(x.adId))),
    )
    .map((x) => ({
      id: x.id,
      account_id: x.profileId,
      kind: x.kind,
      ad_id: x.kind === "share" ? x.adId : null,
      at: x.at,
      weekdays: [...x.weekdays],
      enabled: x.enabled,
      last_run_at: x.lastRunAt,
      limit: x.limit,
    }));
  return { accounts, groups, ads, runs, joins, schedules };
}

const time = (v: string | null | undefined) => (v ? new Date(v).getTime() : 0);
/** A data como o estado a guarda (o Postgres devolve «+00:00» em vez de «Z»). */
const iso = (v: string | null | undefined): string | null =>
  v ? new Date(v).toISOString() : null;

/** As linhas lidas do servidor no estado do painel (passa pela mesma limpeza do estado guardado). */
export function stateFromRows(rows: FastRows, prefs: FastPrefs): FastState {
  const accounts = [...rows.accounts].sort(
    (a, b) =>
      a.position - b.position || time(a.created_at) - time(b.created_at),
  );
  const groupsBy = new Map<string, GroupRow[]>();
  for (const g of rows.groups) {
    const list = groupsBy.get(g.account_id) ?? [];
    list.push(g);
    groupsBy.set(g.account_id, list);
  }
  const fbAccounts: Record<string, unknown> = {};
  for (const a of accounts) {
    if (!a.fb_user_id) continue;
    const list = (groupsBy.get(a.id) ?? []).sort(
      (x, y) => x.position - y.position,
    );
    fbAccounts[a.fb_user_id] = {
      groups: list.map(
        (g): FastGroup => ({
          key: g.key,
          name: g.name,
          url: g.url,
          privacy: g.privacy,
          kind: (g.kind as FastGroup["kind"]) ?? null,
          ...(g.added_at ? { addedAt: iso(g.added_at)! } : {}),
        }),
      ),
      excluded: list.filter((g) => g.excluded).map((g) => g.key),
      readAt: iso(a.groups_read_at),
    };
  }
  const runOf = (r: RunRow) => ({
    id: r.id,
    number: r.number,
    adId: r.ad_id,
    adName: r.ad_name,
    adUrl: r.ad_url,
    adType: r.ad_type,
    fbUserId: r.fb_user_id,
    startedAt: iso(r.started_at),
    endedAt: iso(r.ended_at),
    entries: Array.isArray(r.entries) ? r.entries : [],
  });
  const open = rows.runs.filter((r) => !r.ended_at);
  const closed = rows.runs
    .filter((r) => r.ended_at)
    .sort(
      (a, b) =>
        time(b.ended_at) - time(a.ended_at) ||
        time(b.started_at) - time(a.started_at),
    );
  const raw = {
    profiles: accounts.map((a) => ({
      id: a.id,
      label: a.label,
      email: a.email,
      fbName: a.fb_name,
      fbUserId: a.fb_user_id,
      createdAt: iso(a.created_at),
      joinKeywords: a.join_keywords,
      joinMax: a.join_max,
    })),
    selectedProfileId: prefs.selectedProfileId,
    ads: [...rows.ads]
      .sort((a, b) => time(a.created_at) - time(b.created_at))
      .map((a) => ({
        id: a.id,
        url: a.url,
        name: a.name,
        price: a.price === null ? null : Number(a.price),
        type: a.type,
        createdAt: iso(a.created_at),
        filters: a.filters,
        batchSize: a.batch_size,
        profileId: a.account_id,
      })),
    selectedAdId: prefs.selectedAdId,
    accounts: fbAccounts,
    lastFbUserId: prefs.lastFbUserId,
    runs: Object.fromEntries(open.map((r) => [r.ad_id, runOf(r)])),
    history: closed.map(runOf),
    joins: [...rows.joins]
      .sort((a, b) => time(b.at) - time(a.at))
      .map((j) => ({
        id: j.id,
        key: j.key,
        name: j.name,
        url: j.url,
        query: j.query,
        status: j.status,
        reason: j.reason,
        at: iso(j.at),
        fbUserId: j.fb_user_id,
      })),
    schedules: [...rows.schedules]
      .sort((a, b) => a.at.localeCompare(b.at))
      .map((x) => ({
        id: x.id,
        kind: x.kind,
        adId: x.ad_id,
        at: x.at,
        weekdays: x.weekdays,
        enabled: x.enabled,
        lastRunAt: iso(x.last_run_at),
        limit: x.limit,
        profileId: x.account_id,
      })),
  };
  const state = parseFastState(JSON.stringify(raw));
  // Sem nenhuma conta no servidor: não inventa a «Conta principal» (isso é só para importar do browser).
  return rows.accounts.length
    ? state
    : { ...EMPTY_FAST_STATE, lastFbUserId: prefs.lastFbUserId };
}

// ---------------------------------------------------------------------------
// Diferenças a gravar
// ---------------------------------------------------------------------------

export type FastTable =
  | "fb_fast_accounts"
  | "fb_fast_groups"
  | "fb_fast_ads"
  | "fb_fast_runs"
  | "fb_fast_joins"
  | "fb_fast_schedules";

export type FastOp =
  | { kind: "upsert"; table: FastTable; rows: Record<string, unknown>[] }
  | {
      kind: "update";
      table: "fb_fast_runs";
      id: string;
      patch: Record<string, unknown>;
    }
  | { kind: "append"; runId: string; entries: FastEntry[] }
  | { kind: "delete"; table: FastTable; ids: string[] }
  | { kind: "deleteGroups"; accountId: string; keys: string[] };

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

function changed<T>(prev: T[], next: T[], key: (r: T) => string) {
  const before = new Map(prev.map((r) => [key(r), r] as const));
  const after = new Map(next.map((r) => [key(r), r] as const));
  const upserts: T[] = [];
  const pairs: [T, T][] = [];
  for (const [k, r] of after) {
    const old = before.get(k);
    if (!old) upserts.push(r);
    else if (!same(old, r)) pairs.push([old, r]);
  }
  const removed = [...before.keys()].filter((k) => !after.has(k));
  return { upserts, pairs, removed };
}

/**
 * O que gravar para passar de `prev` a `next`. Pela ordem das chaves
 * estrangeiras: primeiro o que se cria (contas → anúncios → …), no fim o que se
 * apaga (ao contrário).
 */
export function diffRows(prev: FastRows, next: FastRows): FastOp[] {
  const ops: FastOp[] = [];
  const up = (table: FastTable, rows: object[]) =>
    rows.length &&
    ops.push({
      kind: "upsert",
      table,
      rows: rows as Record<string, unknown>[],
    });

  const accounts = changed(prev.accounts, next.accounts, (r) => r.id);
  up("fb_fast_accounts", [
    ...accounts.upserts,
    ...accounts.pairs.map(([, r]) => r),
  ]);
  const ads = changed(prev.ads, next.ads, (r) => r.id);
  up("fb_fast_ads", [...ads.upserts, ...ads.pairs.map(([, r]) => r)]);
  const groups = changed(
    prev.groups,
    next.groups,
    (r) => `${r.account_id}|${r.key}`,
  );
  up("fb_fast_groups", [...groups.upserts, ...groups.pairs.map(([, r]) => r)]);

  // Execuções: grupos novos acrescentam-se; o resto muda-se sem tocar na lista.
  const runs = changed(prev.runs, next.runs, (r) => r.id);
  up("fb_fast_runs", runs.upserts);
  for (const [old, r] of runs.pairs) {
    const { entries: oldEntries, ...oldRest } = old;
    const { entries, ...rest } = r;
    const grows =
      entries.length >= oldEntries.length &&
      same(entries.slice(0, oldEntries.length), oldEntries);
    if (!grows) {
      up("fb_fast_runs", [r]);
      continue;
    }
    if (!same(oldRest, rest)) {
      const patch: Record<string, unknown> = {};
      for (const k of Object.keys(rest) as (keyof typeof rest)[])
        if (!same(oldRest[k], rest[k]) && k !== "id") patch[k] = rest[k];
      ops.push({ kind: "update", table: "fb_fast_runs", id: r.id, patch });
    }
    if (entries.length > oldEntries.length)
      ops.push({
        kind: "append",
        runId: r.id,
        entries: entries.slice(oldEntries.length),
      });
  }
  const schedules = changed(prev.schedules, next.schedules, (r) => r.id);
  up("fb_fast_schedules", [
    ...schedules.upserts,
    ...schedules.pairs.map(([, r]) => r),
  ]);
  // As adesões só se acrescentam (o histórico do browser corta as antigas; o servidor guarda-as).
  const joins = changed(prev.joins, next.joins, (r) => r.id);
  up("fb_fast_joins", joins.upserts);

  if (schedules.removed.length)
    ops.push({
      kind: "delete",
      table: "fb_fast_schedules",
      ids: schedules.removed,
    });
  if (runs.removed.length)
    ops.push({ kind: "delete", table: "fb_fast_runs", ids: runs.removed });
  const byAccount = new Map<string, string[]>();
  for (const k of groups.removed) {
    const [account, ...rest] = k.split("|");
    const list = byAccount.get(account!) ?? [];
    list.push(rest.join("|"));
    byAccount.set(account!, list);
  }
  for (const [accountId, keys] of byAccount)
    ops.push({ kind: "deleteGroups", accountId, keys });
  if (ads.removed.length)
    ops.push({ kind: "delete", table: "fb_fast_ads", ids: ads.removed });
  if (accounts.removed.length)
    ops.push({
      kind: "delete",
      table: "fb_fast_accounts",
      ids: accounts.removed,
    });
  return ops;
}

// ---------------------------------------------------------------------------
// Rede
// ---------------------------------------------------------------------------

/** O trabalhador de uma conta: o perfil do Chrome que a está a usar agora. */
export interface FastWorker {
  chrome: string;
  title?: string;
  done?: number;
  total?: number;
  detail?: string | null;
  at: string;
}

/** Sem sinal de vida há 3 minutos = livre (igual à função fb_fast_claim). */
export const WORKER_STALE_MS = 3 * 60_000;

export function activeWorker(
  w: FastWorker | null | undefined,
  now = Date.now(),
): FastWorker | null {
  return w && now - time(w.at) < WORKER_STALE_MS ? w : null;
}

// O cliente não conhece as tabelas novas (database.types.ts é gerado): fica sem tipos aqui.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = SupabaseClient<any, "public", any>;

export class FastDbError extends Error {
  constructor(
    message: string,
    readonly missing = false,
  ) {
    super(message);
  }
}

function fail(
  where: string,
  error: { message: string; code?: string } | null,
): never {
  const missing =
    !!error &&
    /fb_fast|does not exist|schema cache|PGRST20[0-9]/i.test(
      `${error.message} ${error.code ?? ""}`,
    );
  throw new FastDbError(
    missing
      ? "Falta aplicar a migração 0060 (Partilhas Fast) no Supabase."
      : `Não consegui ${where}: ${error?.message ?? "erro desconhecido"}`,
    missing,
  );
}

export async function loadRows(
  sb: Sb,
): Promise<{ rows: FastRows; workers: Record<string, FastWorker | null> }> {
  const [accounts, groups, ads, runs, joins, schedules] = await Promise.all([
    sb
      .from("fb_fast_accounts")
      .select(
        "id,label,email,fb_name,fb_user_id,position,groups_read_at,join_keywords,join_max,created_at,worker",
      ),
    sb
      .from("fb_fast_groups")
      .select("account_id,key,name,url,privacy,kind,position,excluded,added_at")
      .limit(20000),
    sb
      .from("fb_fast_ads")
      .select(
        "id,account_id,url,name,price,type,filters,batch_size,created_at",
      ),
    sb
      .from("fb_fast_runs")
      .select(
        "id,ad_id,account_id,number,ad_name,ad_url,ad_type,fb_user_id,started_at,ended_at,entries",
      )
      .order("started_at", { ascending: false })
      .limit(1000),
    sb
      .from("fb_fast_joins")
      .select("id,account_id,key,name,url,query,status,reason,fb_user_id,at")
      .order("at", { ascending: false })
      .limit(1000),
    sb
      .from("fb_fast_schedules")
      .select(
        'id,account_id,kind,ad_id,at,weekdays,enabled,last_run_at,"limit"',
      ),
  ]);
  for (const r of [accounts, groups, ads, runs, joins, schedules])
    if (r.error) fail("ler os dados do Fast", r.error);
  const workers: Record<string, FastWorker | null> = {};
  const accountRows = (accounts.data ?? []).map((a) => {
    const { worker, ...row } = a as AccountRow & { worker: FastWorker | null };
    workers[row.id] = worker ?? null;
    return row;
  });
  return {
    rows: {
      accounts: accountRows,
      groups: (groups.data ?? []) as GroupRow[],
      ads: (ads.data ?? []) as AdRow[],
      runs: (runs.data ?? []) as RunRow[],
      joins: (joins.data ?? []) as JoinRow[],
      schedules: (schedules.data ?? []) as ScheduleRow[],
    },
    workers,
  };
}

export async function applyOps(sb: Sb, ops: FastOp[]): Promise<void> {
  for (const op of ops) {
    let res: { error: { message: string; code?: string } | null };
    if (op.kind === "upsert") {
      res = await sb
        .from(op.table)
        .upsert(
          op.rows,
          op.table === "fb_fast_groups"
            ? { onConflict: "account_id,key" }
            : undefined,
        );
    } else if (op.kind === "update") {
      res = await sb.from(op.table).update(op.patch).eq("id", op.id);
    } else if (op.kind === "append") {
      res = await sb.rpc("fb_fast_append_entries", {
        p_run: op.runId,
        p_entries: op.entries,
      });
    } else if (op.kind === "delete") {
      res = await sb.from(op.table).delete().in("id", op.ids);
      if (!res.error) {
        // Sem permissão o Supabase não dá erro: só não apaga. Confirma que já lá não estão.
        const left = await sb.from(op.table).select("id").in("id", op.ids);
        if (left.error) res = left;
        else if (left.data?.length)
          throw new FastDbError(
            "O servidor não deixou apagar (falta a permissão do separador Partilhas nesta conta?). Nada foi apagado.",
          );
      }
    } else {
      res = await sb
        .from("fb_fast_groups")
        .delete()
        .eq("account_id", op.accountId)
        .in("key", op.keys);
    }
    if (res.error) fail("gravar no servidor", res.error);
  }
}

/** Fica com a conta para um trabalho (e dá sinal de vida). false = outro Chrome está a usá-la. */
export async function claimAccount(
  sb: Sb,
  accountId: string,
  chrome: string,
  status: Omit<FastWorker, "chrome" | "at">,
): Promise<boolean> {
  const { data, error } = await sb.rpc("fb_fast_claim", {
    p_account: accountId,
    p_chrome: chrome,
    p_status: status,
  });
  if (error) fail("reservar a conta", error);
  return data === true;
}

export async function releaseAccount(
  sb: Sb,
  accountId: string,
  chrome: string,
): Promise<void> {
  await sb.rpc("fb_fast_release", { p_account: accountId, p_chrome: chrome });
}

/** Um horário corre num só Chrome: true se foi este a ficar com ele. */
export async function claimSchedule(
  sb: Sb,
  scheduleId: string,
): Promise<boolean> {
  const { data, error } = await sb.rpc("fb_fast_claim_schedule", {
    p_schedule: scheduleId,
  });
  if (error) fail("marcar o horário", error);
  return data === true;
}

// ---------------------------------------------------------------------------
// Importar o que estava guardado no browser (antes da 0060)
// ---------------------------------------------------------------------------

/**
 * Prepara o estado antigo do browser para o servidor: ids que não são UUID
 * (e o id fixo da «Conta principal», igual em todos os browsers) passam a ids
 * novos, com as referências corrigidas; adesões sem id ganham um.
 */
export function prepareImport(
  state: FastState,
  newId: () => string,
): FastState {
  const profileMap = new Map<string, string>();
  for (const p of state.profiles)
    profileMap.set(
      p.id,
      isUuid(p.id) && p.id !== "00000000-0000-4000-8000-000000000001"
        ? p.id
        : newId(),
    );
  const adMap = new Map<string, string>();
  for (const a of state.ads) adMap.set(a.id, isUuid(a.id) ? a.id : newId());
  const pid = (id: string) => profileMap.get(id) ?? id;
  const aid = (id: string) => adMap.get(id) ?? id;
  const run = (r: FastState["history"][number]) => ({
    ...r,
    id: isUuid(r.id) ? r.id : newId(),
    adId: aid(r.adId),
  });
  return {
    ...state,
    profiles: state.profiles.map((p) => ({ ...p, id: pid(p.id) })),
    selectedProfileId: state.selectedProfileId
      ? pid(state.selectedProfileId)
      : null,
    ads: state.ads.map((a) => ({
      ...a,
      id: aid(a.id),
      profileId: pid(a.profileId),
    })),
    selectedAdId: state.selectedAdId ? aid(state.selectedAdId) : null,
    runs: Object.fromEntries(
      Object.entries(state.runs).map(([k, r]) => [aid(k), run(r)]),
    ),
    history: state.history.map(run),
    joins: state.joins.map((j) => (isUuid(j.id) ? j : { ...j, id: newId() })),
    schedules: state.schedules.map((x) => ({
      ...x,
      id: isUuid(x.id) ? x.id : newId(),
      profileId: pid(x.profileId),
      adId: x.adId ? aid(x.adId) : null,
    })),
  };
}
