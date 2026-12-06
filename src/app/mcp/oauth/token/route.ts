import {
  issueTokens,
  mcpEnabled,
  NO_STORE,
  pkceMatches,
  readClientId,
  readCode,
  readRefreshToken,
  refreshSupabase,
  sha256b64url,
} from "@/lib/mcp/oauth";
import { disabled, preflight, withCors } from "@/lib/mcp/http";

// Troca do código por tokens e renovação (OAuth 2.1, cliente público + PKCE).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(error: string, description: string, status = 400): Response {
  return withCors(Response.json({ error, error_description: description }, { status, headers: NO_STORE }));
}

async function readBody(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const j = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(j).map(([k, v]) => [k, typeof v === "string" ? v : ""]));
  }
  const text = await request.text();
  return Object.fromEntries(new URLSearchParams(text));
}

export async function POST(request: Request) {
  if (!mcpEnabled()) return disabled();
  const body = await readBody(request);
  const clientId = body.client_id ?? "";
  const client = await readClientId(clientId);
  if (!client) return fail("invalid_client", "Cliente desconhecido.", 401);

  if (body.grant_type === "authorization_code") {
    const code = await readCode(body.code ?? "");
    if (!code) return fail("invalid_grant", "Código inválido ou expirado.");
    if (code.c !== (await sha256b64url(clientId))) return fail("invalid_grant", "O código não é deste cliente.");
    if (body.redirect_uri && body.redirect_uri !== code.r) return fail("invalid_grant", "redirect_uri diferente.");
    if (!(await pkceMatches(body.code_verifier ?? "", code.ch))) return fail("invalid_grant", "code_verifier inválido.");
    return withCors(Response.json(await issueTokens(code.s, clientId), { headers: NO_STORE }));
  }

  if (body.grant_type === "refresh_token") {
    const refresh = await readRefreshToken(body.refresh_token ?? "");
    if (!refresh) return fail("invalid_grant", "Token de renovação inválido ou expirado.");
    if (refresh.c !== (await sha256b64url(clientId))) return fail("invalid_grant", "O token não é deste cliente.");
    const session = await refreshSupabase(refresh.rt);
    if (!session) return fail("invalid_grant", "A sessão terminou. Volte a ligar o conector.");
    return withCors(Response.json(await issueTokens(session, clientId), { headers: NO_STORE }));
  }

  return fail("unsupported_grant_type", "Use authorization_code ou refresh_token.");
}

export const OPTIONS = preflight;
