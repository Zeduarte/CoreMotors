import { mcpEnabled, protectedResourceMetadata, publicOrigin } from "@/lib/mcp/oauth";
import { disabled, json, preflight } from "@/lib/mcp/http";

// Metadados OAuth do servidor MCP (RFC 9728): diz ao Claude onde autorizar.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  if (!mcpEnabled()) return disabled();
  return json(protectedResourceMetadata(publicOrigin(request)));
}

export const OPTIONS = preflight;
