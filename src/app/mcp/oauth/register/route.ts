import { mcpEnabled, newClientId, redirectAllowed } from "@/lib/mcp/oauth";
import { disabled, json, preflight } from "@/lib/mcp/http";

// Registo dinâmico de clientes OAuth (RFC 7591), sem base de dados: o
// client_id é um bloco cifrado com os endereços de retorno.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!mcpEnabled()) return disabled();
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid_client_metadata", error_description: "JSON inválido." }, { status: 400 });
  }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  if (!uris.length || uris.length > 10) {
    return json({ error: "invalid_redirect_uri", error_description: "Indique entre 1 e 10 redirect_uris." }, { status: 400 });
  }
  const refused = uris.filter((u) => !redirectAllowed(u));
  if (refused.length) {
    return json(
      {
        error: "invalid_redirect_uri",
        error_description: `Endereço de retorno não autorizado: ${refused[0]}. Acrescente-o a MCP_OAUTH_REDIRECT_URIS.`,
      },
      { status: 400 },
    );
  }
  const name = typeof body.client_name === "string" ? body.client_name.slice(0, 80) : "Cliente MCP";
  const clientId = await newClientId({ r: uris, n: name });
  return json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
    { status: 201 },
  );
}

export const OPTIONS = preflight;
