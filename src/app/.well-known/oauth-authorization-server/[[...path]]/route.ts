import { authorizationServerMetadata, mcpEnabled, publicOrigin } from "@/lib/mcp/oauth";
import { disabled, json, preflight } from "@/lib/mcp/http";

// Metadados do servidor de autorização (RFC 8414) do conector MCP.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  if (!mcpEnabled()) return disabled();
  return json(authorizationServerMetadata(publicOrigin(request)));
}

export const OPTIONS = preflight;
