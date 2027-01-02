/**
 * «Partilhar remotamente» (migração 0065): o telemóvel deixa um pedido e um
 * computador com a extensão Fast, do mesmo utilizador, vai buscá-lo e partilha.
 *
 * As partes puras (sem rede) estão em cima e têm testes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  FastDbError,
  WORKER_STALE_MS,
  activeWorker,
  type FastWorker,
} from "@/lib/fb-fast-db";

export interface RemoteRequest {
  id: string;
  ad_id: string;
  account_id: string;
  status: "pending" | "running" | "done" | "failed" | "cancelled";
  message: string;
  beat_at: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface RemoteDevice {
  id: string;
  /** A conta para que esse Chrome trabalha (null = qualquer uma). */
  account_id: string | null;
  last_seen_at: string;
}

export interface RemoteData {
  requests: RemoteRequest[];
  devices: RemoteDevice[];
}

/** Ao fim de 1 hora sem ninguém o ir buscar, o pedido já não corre (igual às funções da 0065). */
export const REMOTE_EXPIRES_MS = 60 * 60_000;
/** Um computador ligado começa em menos do que isto; depois, algo o impede. */
const REMOTE_SLOW_MS = 2 * 60_000;

const ms = (v: string | null) => (v ? new Date(v).getTime() : 0);

const clock = (at: number) =>
  new Date(at).toLocaleTimeString("pt-PT", {
    timeZone: "Europe/Lisbon",
    hour: "2-digit",
    minute: "2-digit",
  });

/** Um computador ligado agora que possa partilhar com esta conta. */
export function onlineDevice(
  devices: RemoteDevice[],
  accountId: string,
  now = Date.now(),
): RemoteDevice | null {
  return (
    devices.find(
      (d) =>
        (!d.account_id || d.account_id === accountId) &&
        now - ms(d.last_seen_at) < WORKER_STALE_MS,
    ) ?? null
  );
}

export interface RemoteNotice {
  /** Ainda à espera ou a correr (dá para cancelar; não se pede outro). */
  open: boolean;
  tone: "wait" | "work" | "good" | "bad" | "off";
  text: string;
}

/** O que dizer de um pedido, a quem o fez. */
export function remoteNotice(
  r: RemoteRequest,
  devices: RemoteDevice[],
  worker: FastWorker | null | undefined,
  now = Date.now(),
): RemoteNotice {
  const at = r.finished_at ? ` (${clock(ms(r.finished_at))})` : "";
  switch (r.status) {
    case "pending": {
      const expires = ms(r.created_at) + REMOTE_EXPIRES_MS;
      if (now >= expires)
        return {
          open: false,
          tone: "bad",
          text: "Nenhum computador foi buscar o pedido durante 1 hora, e já não vai correr. Pode pedir outra vez.",
        };
      if (!devices.length)
        return {
          open: true,
          tone: "wait",
          text: "Ainda não há nenhum computador preparado. No computador, abra Partilhas uma vez no Chrome que tem a extensão Fast, com este mesmo utilizador.",
        };
      if (!onlineDevice(devices, r.account_id, now))
        return {
          open: true,
          tone: "wait",
          text: `Nenhum computador ligado. O pedido espera até às ${clock(expires)}: ligue o computador e abra o Chrome.`,
        };
      if (now - ms(r.created_at) > REMOTE_SLOW_MS)
        return {
          open: true,
          tone: "wait",
          text: "O computador está ligado, mas ainda não começou: pode estar a meio de outra partilha, ou sem sessão iniciada no backoffice.",
        };
      return {
        open: true,
        tone: "wait",
        text: "Pedido enviado. O computador começa dentro de 1 minuto.",
      };
    }
    case "running": {
      if (now - ms(r.beat_at) >= WORKER_STALE_MS)
        return {
          open: false,
          tone: "bad",
          text: "O computador deixou de responder a meio. Veja em baixo os grupos que já foram e peça outra vez para continuar.",
        };
      const w = activeWorker(worker, now);
      return {
        open: true,
        tone: "work",
        text: w?.total
          ? `A partilhar no computador: ${w.done ?? 0} de ${w.total}.`
          : "O computador começou a partilhar.",
      };
    }
    case "done":
      return { open: false, tone: "good", text: `Feito${at}: ${r.message}` };
    case "failed":
      return {
        open: false,
        tone: "bad",
        text: `O computador não conseguiu acabar${at}: ${r.message}`,
      };
    case "cancelled":
      return {
        open: false,
        tone: "off",
        text: `Cancelado${at}.${r.message ? ` ${r.message}` : ""}`,
      };
  }
}

/** O resultado de um pedido: quantos foram publicados e, se algo correu mal, o quê. */
export function remoteResult(
  count: { published: number; tried: number } | null,
  problem: string | null,
): { ok: boolean; message: string } {
  const done = count?.tried
    ? `${count.published} de ${count.tried} publicado${count.tried === 1 ? "" : "s"}.`
    : "";
  return {
    ok: !problem && !!done,
    message:
      [done, problem].filter(Boolean).join(" ") || "Nada foi partilhado.",
  };
}

// ---------------------------------------------------------------------------
// Rede
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = SupabaseClient<any, "public", any>;

function fail(
  where: string,
  error: { message: string; code?: string },
): never {
  const missing =
    /fb_fast_(remote|device)/i.test(error.message) &&
    /does not exist|schema cache|PGRST20[0-9]|42P01|42883/i.test(
      `${error.message} ${error.code ?? ""}`,
    );
  throw new FastDbError(
    missing
      ? "Falta aplicar a migração 0065 (Partilhar remotamente) no Supabase."
      : `Não consegui ${where}: ${error.message}`,
    missing,
  );
}

async function rpc<T>(
  sb: Sb,
  where: string,
  fn: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) fail(where, error);
  return data as T;
}

/** Os pedidos das últimas 12 horas (o mais recente primeiro) e os computadores preparados. */
export async function loadRemote(sb: Sb): Promise<RemoteData> {
  const since = new Date(Date.now() - 12 * 3600_000).toISOString();
  const [requests, devices] = await Promise.all([
    sb
      .from("fb_fast_remote")
      .select(
        "id,ad_id,account_id,status,message,beat_at,created_at,finished_at",
      )
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(50),
    sb.from("fb_fast_devices").select("id,account_id,last_seen_at"),
  ]);
  for (const r of [requests, devices])
    if (r.error) fail("ler os pedidos remotos", r.error);
  return {
    requests: (requests.data ?? []) as RemoteRequest[],
    devices: (devices.data ?? []) as RemoteDevice[],
  };
}

export const sendRemote = (sb: Sb, adId: string) =>
  rpc<string>(sb, "enviar o pedido", "fb_fast_remote_send", { p_ad: adId });

export const cancelRemote = (sb: Sb, id: string) =>
  rpc<null>(sb, "cancelar o pedido", "fb_fast_remote_cancel", {
    p_request: id,
  });

/** Regista este Chrome e devolve a chave dele. */
export const registerDevice = (
  sb: Sb,
  chrome: string,
  accountId: string | null,
) =>
  rpc<string>(sb, "registar este computador", "fb_fast_device_register", {
    p_chrome: chrome,
    p_account: accountId,
  });

/** Há algum pedido que este Chrome possa fazer agora? */
export const pingRemote = (sb: Sb, key: string) =>
  rpc<string | null>(sb, "ver os pedidos", "fb_fast_remote_ping", {
    p_key: key,
  });

/** Fica com o pedido; devolve o anúncio a partilhar (null = já não é para este Chrome). */
export const claimRemote = (sb: Sb, id: string, chrome: string) =>
  rpc<string | null>(sb, "ficar com o pedido", "fb_fast_remote_claim", {
    p_request: id,
    p_chrome: chrome,
  });

/** Sinal de vida durante a partilha; «cancelled» = parar. */
export const beatRemote = (sb: Sb, id: string) =>
  rpc<RemoteRequest["status"] | null>(
    sb,
    "dar sinal de vida",
    "fb_fast_remote_beat",
    { p_request: id },
  );

export const finishRemote = (
  sb: Sb,
  id: string,
  ok: boolean,
  message: string,
) =>
  rpc<null>(sb, "fechar o pedido", "fb_fast_remote_finish", {
    p_request: id,
    p_ok: ok,
    p_message: message,
  });
