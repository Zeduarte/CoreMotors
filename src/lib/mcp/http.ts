import "server-only";

/** CORS dos endpoints do MCP: o MCP Inspector chama-os a partir do browser. Não há cookies envolvidos. */
export const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

export function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  return withCors(Response.json(body, { ...init, headers: { "Cache-Control": "no-store", ...(init.headers ?? {}) } }));
}

export function disabled(): Response {
  return json(
    { error: "unavailable", error_description: "O conector MCP não está configurado (MCP_OAUTH_SECRET em falta)." },
    { status: 503 },
  );
}
