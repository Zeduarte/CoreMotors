/**
 * Conversa com a extensão «CoreMotors Partilhas Fast» (pasta /extension-fast),
 * no browser. Igual à da extensão Low (`fb-extension.ts`), mas com nomes de
 * mensagens próprios: as duas extensões podem estar instaladas ao mesmo tempo.
 */
import type { FastStatus } from "@/lib/fb-fast";
import type { FbJoinStatus } from "@/lib/supabase/database.types";

const PAGE = "coremotors-fast-page";
const EXT = "coremotors-fast-ext";

export interface FastHello {
  version: string;
  paired: boolean;
  fbUserId: string | null;
  /** Os perfis do Fast com email e palavra-passe guardados na extensão (só os ids). */
  logins: string[];
  /** As contas do Facebook com sessão guardada na extensão (só os ids). */
  sessions: string[];
  /** O Chrome está a meio de um trabalho (deste ou de outro site). */
  busy: boolean;
}

export interface FastShareResult {
  status: FastStatus;
  reason: string;
  stop: boolean;
  postUrl?: string;
}

export interface FastJoinResult {
  status: FbJoinStatus;
  reason: string;
  stop: boolean;
}

export interface FastScheduleItem {
  id: string;
  at: string;
  weekdays: number[];
  enabled: boolean;
}

type Command =
  | { type: "hello" }
  | { type: "readPicker"; payload: { adUrl: string } }
  | {
      type: "share";
      payload: { adUrl: string; groupName: string; groupUrl: string | null };
    }
  | {
      type: "joinFirst";
      payload: {
        query: string;
        max: number;
        skipKeys: string[];
        skipNames: string[];
      };
    }
  | { type: "setSchedules"; payload: { items: FastScheduleItem[] } }
  | {
      type: "setRemote";
      payload: { url: string; anonKey: string; key: string };
    }
  | {
      type: "saveLogin";
      payload: { profileId: string; email: string; password: string };
    }
  | {
      type: "forgetLogin";
      payload: { profileId: string; fbUserId: string | null };
    }
  | {
      type: "switchAccount";
      payload: {
        profileId: string;
        fbUserId: string | null;
        known: string[];
        names: string[];
      };
    }
  | { type: "autoDone" };

export class FastExtensionError extends Error {
  constructor(
    message: string,
    readonly code: "missing" | "not_paired" | "failed" = "failed",
  ) {
    super(message);
  }
}

let seq = 0;

function send<T>(command: Command, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = `fast-${Date.now()}-${++seq}`;
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(
        command.type === "hello"
          ? new FastExtensionError("A extensão Fast não respondeu.", "missing")
          : new FastExtensionError(
              "A extensão Fast deixou de responder. Veja a janela do Facebook e tente de novo.",
            ),
      );
    }, timeoutMs);
    function onMessage(e: MessageEvent) {
      if (e.source !== window || e.origin !== window.location.origin) return;
      const data = e.data as {
        source?: string;
        id?: string;
        ok?: boolean;
        result?: T;
        error?: string;
        code?: string;
      };
      if (!data || data.source !== EXT || data.id !== id) return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      if (data.ok) resolve(data.result as T);
      else
        reject(
          new FastExtensionError(
            data.error || "A extensão Fast devolveu um erro.",
            data.code === "not_paired" ? "not_paired" : "failed",
          ),
        );
    }
    window.addEventListener("message", onMessage);
    window.postMessage(
      { source: PAGE, id, ...command },
      window.location.origin,
    );
  });
}

/**
 * A extensão está aqui? O service worker pode estar a dormir (o Chrome
 * desliga-o ao fim de uns segundos sem uso) e demorar a acordar: tenta duas
 * vezes antes de dizer que não está instalada.
 */
export async function fastHello(): Promise<FastHello> {
  let h: Partial<FastHello>;
  try {
    h = await send<FastHello>({ type: "hello" }, 3000);
  } catch (e) {
    if (!(e instanceof FastExtensionError) || e.code !== "missing") throw e;
    h = await send<FastHello>({ type: "hello" }, 3000);
  }
  // Uma extensão antiga (sem contas) não manda as listas.
  return {
    version: String(h.version ?? ""),
    paired: !!h.paired,
    fbUserId: h.fbUserId ?? null,
    logins: Array.isArray(h.logins) ? h.logins : [],
    sessions: Array.isArray(h.sessions) ? h.sessions : [],
    busy: !!h.busy,
  };
}

/**
 * Fim de um horário: a extensão fecha este separador, se foi ela que o abriu
 * para o horário. Nunca falha (uma extensão antiga não conhece o pedido).
 */
export async function fastAutoDone(): Promise<void> {
  try {
    await send({ type: "autoDone" }, 3000);
  } catch {
    // Extensão antiga ou a dormir: o separador fica aberto, como antes.
  }
}

/** Guarda o email e a palavra-passe da conta na extensão (a página não os guarda). */
export function fastSaveLogin(
  profileId: string,
  email: string,
  password: string,
): Promise<{ saved: boolean }> {
  return send(
    { type: "saveLogin", payload: { profileId, email, password } },
    10_000,
  );
}

/** Apaga da extensão o login da conta e a sessão guardada dela. */
export function fastForgetLogin(
  profileId: string,
  fbUserId: string | null,
): Promise<{ forgotten: boolean }> {
  return send(
    { type: "forgetLogin", payload: { profileId, fbUserId } },
    10_000,
  );
}

/**
 * Põe o Chrome na conta do perfil (repõe a sessão guardada ou entra com o
 * login guardado). `known`: as contas do Facebook dos perfis, cuja sessão a
 * extensão pode guardar ao sair delas. `names`: o nome da conta no Facebook,
 * para a escolher na lista de contas da página de login.
 */
export function fastSwitchAccount(
  profileId: string,
  fbUserId: string | null,
  known: string[],
  names: string[] = [],
): Promise<{ fbUserId: string; how: "already" | "session" | "login" }> {
  return send(
    { type: "switchAccount", payload: { profileId, fbUserId, known, names } },
    7 * 60_000,
  );
}

export interface PickerGroup {
  name: string;
  privacy: "public" | "private";
  url: string | null;
}

/** Abre o anúncio → Partilhar → Grupo e lê a lista dessa janela (os grupos onde se pode partilhar), pela ordem. */
export function fastReadPicker(
  adUrl: string,
): Promise<{ fbUserId: string; groups: PickerGroup[] }> {
  return send({ type: "readPicker", payload: { adUrl } }, 5 * 60_000);
}

export function fastShare(
  adUrl: string,
  groupName: string,
  groupUrl: string | null,
): Promise<FastShareResult> {
  return send<FastShareResult>(
    { type: "share", payload: { adUrl, groupName, groupUrl } },
    4 * 60_000,
  );
}

export interface FastJoinFirstResult {
  fbUserId: string;
  results: {
    key: string;
    name: string;
    url: string | null;
    status: FastJoinResult["status"];
    reason: string;
  }[];
  stop: boolean;
  reason: string;
}

/** Abre a pesquisa por `query` e carrega em «Aderir» nos primeiros `max` grupos (saltando os conhecidos). */
export function fastJoinFirst(
  query: string,
  max: number,
  skipKeys: string[],
  skipNames: string[],
): Promise<FastJoinFirstResult> {
  return send<FastJoinFirstResult>(
    { type: "joinFirst", payload: { query, max, skipKeys, skipNames } },
    2 * 60_000 + max * 30_000,
  );
}

/** Entrega à extensão os horários (ela abre a página Fast à hora certa). */
export function fastSetSchedules(
  items: FastScheduleItem[],
): Promise<{ saved: number }> {
  return send<{ saved: number }>(
    { type: "setSchedules", payload: { items } },
    5000,
  );
}

/**
 * Entrega à extensão a chave deste Chrome, para ela saber dos pedidos feitos no
 * telemóvel («Partilhar remotamente») mesmo com esta página fechada.
 */
export function fastSetRemote(
  url: string,
  anonKey: string,
  key: string,
): Promise<{ saved: boolean }> {
  return send<{ saved: boolean }>(
    { type: "setRemote", payload: { url, anonKey, key } },
    5000,
  );
}
