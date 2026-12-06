import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { runAsMcpUser } from "@/lib/mcp/context";
import { CORS, disabled, preflight, withCors } from "@/lib/mcp/http";
import { ACCESS_MARGIN_S, mcpEnabled, publicOrigin, readAccessToken } from "@/lib/mcp/oauth";
import { createMcpServer } from "@/lib/mcp/server";

/**
 * Servidor MCP do backoffice (Streamable HTTP, sem estado): o conector
 * personalizado do Claude aponta para https://<site>/mcp.
 *
 * Cada pedido traz o token OAuth; as ferramentas correm em nome de quem
 * autorizou o conector, com as mesmas regras e permissões do backoffice.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `description` vai num cabeçalho HTTP: só ASCII. */
function unauthorized(request: Request, description: string): Response {
  const meta = `${publicOrigin(request)}/.well-known/oauth-protected-resource/mcp`;
  return new Response(JSON.stringify({ error: "invalid_token", error_description: description }), {
    status: 401,
    headers: {
      ...CORS,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "WWW-Authenticate": `Bearer resource_metadata="${meta}", error="invalid_token", error_description="${description}"`,
    },
  });
}

export async function POST(request: Request) {
  if (!mcpEnabled()) return disabled();
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) return unauthorized(request, "Missing bearer token");
  const token = await readAccessToken(match[1]!);
  if (!token) return unauthorized(request, "Invalid or expired token");
  if (token.ae - Math.floor(Date.now() / 1000) < ACCESS_MARGIN_S / 2) return unauthorized(request, "Expired token");

  return runAsMcpUser(token.at, token.ae, async () => {
    const server = createMcpServer();
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return withCors(await transport.handleRequest(request));
    } finally {
      await server.close().catch(() => {});
    }
  });
}

/** Sem estado: não há stream de eventos (GET) nem sessões para terminar (DELETE). */
function notAllowed(): Response {
  return withCors(
    new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Método não suportado (servidor sem estado)." }, id: null }), {
      status: 405,
      headers: { "Content-Type": "application/json", Allow: "POST, OPTIONS" },
    }),
  );
}

export const GET = notAllowed;
export const DELETE = notAllowed;
export const OPTIONS = preflight;
