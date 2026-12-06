import "server-only";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { internalEmail, isUsername } from "@/lib/usernames";

/**
 * OAuth 2.1 do conector MCP (o que o Claude pede aos conectores
 * personalizados): registo dinâmico do cliente, autorização com PKCE e
 * renovação de tokens.
 *
 * Nada fica guardado na base de dados: o id do cliente, o código e os tokens
 * são blocos cifrados (AES-256-GCM) com a chave `MCP_OAUTH_SECRET`. O token de
 * acesso leva a sessão Supabase do utilizador que autorizou — o Claude trabalha
 * com as permissões dele — e o de renovação leva o refresh token dessa sessão.
 * Mudar `MCP_OAUTH_SECRET` desliga todos os conectores de uma vez.
 */

export const ACCESS_MARGIN_S = 120;
const CODE_TTL_S = 120;
const CLIENT_TTL_S = 365 * 24 * 3600;
const REFRESH_TTL_S = 60 * 24 * 3600;

/** Os endereços de retorno sempre aceites: o Claude (web e apps) e o próprio computador (MCP Inspector, Claude Code). */
const DEFAULT_REDIRECTS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
];

export function oauthSecret(): string | null {
  const s = process.env.MCP_OAUTH_SECRET ?? "";
  return s.length >= 32 ? s : null;
}

export function mcpEnabled(): boolean {
  return Boolean(oauthSecret() && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

// ---- Cifra ------------------------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}
function fromB64url(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, "base64url"));
}

const keys = new Map<string, Promise<CryptoKey>>();
function keyFor(purpose: string): Promise<CryptoKey> {
  const secret = oauthSecret();
  if (!secret) throw new Error("MCP_OAUTH_SECRET em falta");
  const id = `${purpose}:${secret}`;
  let key = keys.get(id);
  if (!key) {
    key = crypto.subtle
      .digest("SHA-256", enc.encode(`coremotors-mcp:${purpose}:${secret}`))
      .then((raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]));
    keys.set(id, key);
  }
  return key;
}

export type TokenKind = "client" | "code" | "access" | "refresh";

/** Cifra `payload` (com o tipo e a validade) num texto seguro para URL. */
export async function seal(kind: TokenKind, payload: Record<string, unknown>, ttlSeconds: number): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = enc.encode(JSON.stringify({ ...payload, k: kind, exp: Math.floor(Date.now() / 1000) + ttlSeconds }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(kind), body));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return b64url(out);
}

/** Decifra e valida o tipo e a validade. `null` se for falso, de outro tipo ou expirado. */
export async function open<T extends Record<string, unknown>>(kind: TokenKind, token: string): Promise<(T & { exp: number }) | null> {
  if (!token || token.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  try {
    const raw = fromB64url(token);
    if (raw.length < 29) return null;
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, await keyFor(kind), raw.slice(12));
    const data = JSON.parse(dec.decode(plain)) as T & { k: string; exp: number };
    if (data.k !== kind || typeof data.exp !== "number" || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}

export async function sha256b64url(text: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text))));
}

/** PKCE S256: base64url(sha256(verifier)) === challenge. */
export async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return (await sha256b64url(verifier)) === challenge;
}

// ---- Endereços ----------------------------------------------------------------

/** O endereço público do servidor (o que o Claude usou para chegar aqui). */
export function publicOrigin(request: Request): string {
  const forced = process.env.MCP_PUBLIC_URL?.replace(/\/$/, "");
  if (forced) return forced;
  return new URL(request.url).origin;
}

/**
 * Endereços de retorno aceites. Sem esta lista, qualquer site podia registar
 * um cliente e levar alguém da equipa a autorizá-lo (ficava com a sessão).
 * Extra: `MCP_OAUTH_REDIRECT_URIS` (separados por vírgulas).
 */
export function redirectAllowed(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) return true;
  const extra = (process.env.MCP_OAUTH_REDIRECT_URIS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const exact = `${u.origin}${u.pathname}`;
  return [...DEFAULT_REDIRECTS, ...extra].some((allowed) => allowed === exact || allowed === uri);
}

// ---- Clientes, códigos e tokens -------------------------------------------------

export interface ClientInfo extends Record<string, unknown> {
  r: string[];
  n: string;
}

export function newClientId(info: ClientInfo): Promise<string> {
  return seal("client", info, CLIENT_TTL_S);
}

export function readClientId(clientId: string): Promise<(ClientInfo & { exp: number }) | null> {
  return open<ClientInfo>("client", clientId);
}

export interface SupabaseSession {
  access_token: string;
  refresh_token: string;
  /** Segundos desde 1970. */
  expires_at: number;
  user_id: string;
}

export async function newCode(session: SupabaseSession, clientId: string, redirectUri: string, challenge: string): Promise<string> {
  return seal("code", { s: session, c: await sha256b64url(clientId), r: redirectUri, ch: challenge }, CODE_TTL_S);
}

export async function readCode(code: string) {
  return open<{ s: SupabaseSession; c: string; r: string; ch: string }>("code", code);
}

export interface TokenSet {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** O par de tokens do Claude a partir da sessão Supabase. */
export async function issueTokens(session: SupabaseSession, clientId: string): Promise<TokenSet> {
  const now = Math.floor(Date.now() / 1000);
  const ttl = Math.max(60, session.expires_at - now - ACCESS_MARGIN_S);
  const cid = await sha256b64url(clientId);
  return {
    access_token: await seal("access", { at: session.access_token, ae: session.expires_at, u: session.user_id }, ttl),
    token_type: "Bearer",
    expires_in: ttl,
    refresh_token: await seal("refresh", { rt: session.refresh_token, c: cid, u: session.user_id }, REFRESH_TTL_S),
    scope: "backoffice",
  };
}

export async function readAccessToken(token: string) {
  return open<{ at: string; ae: number; u: string }>("access", token);
}

export async function readRefreshToken(token: string) {
  return open<{ rt: string; c: string; u: string }>("refresh", token);
}

// ---- Supabase Auth --------------------------------------------------------------

function authClient() {
  return createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** O email de Auth de um nome de utilizador (como no login do backoffice). */
async function loginEmailFor(username: string): Promise<string> {
  const admin = createAdminClient();
  if (admin) {
    try {
      const { data, error } = await admin.rpc("login_email", { p_username: username });
      if (!error && typeof data === "string" && data) return data;
    } catch {
      // Sem ligação: usa o email interno (como o login do backoffice).
    }
  }
  return internalEmail(username);
}

const WRONG = "Nome de utilizador ou palavra-passe incorretos.";

/**
 * Entra com nome de utilizador e palavra-passe numa sessão NOVA (só do
 * conector): não mexe na sessão do browser, e terminar uma não termina a outra.
 */
export async function passwordLogin(username: string, password: string): Promise<{ session: SupabaseSession } | { error: string }> {
  if (!username || !password) return { error: "Preencha o nome de utilizador e a palavra-passe." };
  if (!isUsername(username)) return { error: WRONG };
  const email = await loginEmailFor(username);
  try {
    const { data, error } = await authClient().auth.signInWithPassword({ email, password });
    if (error || !data.session) {
      if (error?.status === 429) return { error: "Demasiadas tentativas seguidas. Aguarde alguns minutos." };
      if (error?.code === "user_banned") return { error: "O acesso desta conta está suspenso." };
      return { error: WRONG };
    }
    return { session: toSession(data.session) };
  } catch {
    return { error: "Não foi possível contactar o serviço de autenticação." };
  }
}

export async function refreshSupabase(refreshToken: string): Promise<SupabaseSession | null> {
  try {
    const { data, error } = await authClient().auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data.session) return null;
    return toSession(data.session);
  } catch {
    return null;
  }
}

function toSession(s: { access_token: string; refresh_token: string; expires_at?: number; expires_in: number; user: { id: string } }): SupabaseSession {
  return {
    access_token: s.access_token,
    refresh_token: s.refresh_token,
    expires_at: s.expires_at ?? Math.floor(Date.now() / 1000) + s.expires_in,
    user_id: s.user.id,
  };
}

// ---- Metadados ------------------------------------------------------------------

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/mcp/oauth/authorize`,
    token_endpoint: `${origin}/mcp/oauth/token`,
    registration_endpoint: `${origin}/mcp/oauth/register`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["backoffice"],
    service_documentation: `${origin}/admin`,
  };
}

export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: ["backoffice"],
    bearer_methods_supported: ["header"],
    resource_name: "Backoffice do stand",
  };
}

export const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" } as const;

export function oauthError(error: string, description: string, status = 400): Response {
  return Response.json({ error, error_description: description }, { status, headers: NO_STORE });
}
