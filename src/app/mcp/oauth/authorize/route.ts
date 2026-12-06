import { mcpEnabled, newCode, passwordLogin, readClientId, redirectAllowed } from "@/lib/mcp/oauth";
import { getBranding } from "@/lib/queries";

/**
 * Autorização do conector: o Claude abre esta página, a pessoa entra com o
 * nome de utilizador e a palavra-passe do backoffice, e o Claude recebe um
 * código para trocar por tokens. O Claude fica com as permissões DESSA pessoa
 * (separadores, carros/motas, papel).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface AuthParams {
  client_id: string;
  redirect_uri: string;
  state: string;
  code_challenge: string;
  code_challenge_method: string;
  response_type: string;
}

const FIELDS: (keyof AuthParams)[] = ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "response_type"];

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Frame-Options": "DENY",
  // Sem `form-action`: o Chrome aplica-o também ao 303 de volta para o cliente
  // (claude.ai), e o login ficava parado depois de «Autorizar». A página não tem
  // scripts e tudo o que mostra é escapado.
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  "Referrer-Policy": "no-referrer",
};

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0c;color:#f4f1ea;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{width:min(420px,92vw);background:#151517;border:1px solid #2a2a2e;border-radius:16px;padding:28px}
h1{font-size:20px;margin:0 0 8px}p{color:#bdb8ae;margin:0 0 16px;font-size:14px}
label{display:block;font-size:13px;margin:12px 0 4px;color:#d9d4ca}
input{box-sizing:border-box;width:100%;padding:10px 12px;border-radius:10px;border:1px solid #34343a;background:#0f0f11;color:#f4f1ea;font-size:15px}
button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:10px;background:#c9a96e;color:#111;font-weight:600;font-size:15px;cursor:pointer}
.err{background:#3a1717;border:1px solid #6b2a2a;color:#f3c2c2;padding:10px 12px;border-radius:10px;font-size:14px;margin-bottom:12px}
ul{color:#bdb8ae;font-size:13px;padding-left:18px;margin:0 0 8px}
</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: PAGE_HEADERS });
}

function errorPage(message: string): Response {
  return page("Pedido inválido", `<h1>Pedido de autorização inválido</h1><p>${esc(message)}</p>`, 400);
}

/** Valida o pedido; devolve a mensagem de erro, ou `null` se estiver bom. */
async function problem(p: AuthParams): Promise<{ error: string; client?: undefined } | { error: null; client: { n: string } }> {
  if (!mcpEnabled()) return { error: "O conector MCP não está configurado neste site." };
  const client = await readClientId(p.client_id);
  if (!client) return { error: "Cliente desconhecido. Remova e volte a adicionar o conector." };
  if (!p.redirect_uri || !client.r.includes(p.redirect_uri) || !redirectAllowed(p.redirect_uri))
    return { error: "Endereço de retorno não autorizado." };
  if (p.response_type !== "code") return { error: "Só é suportado response_type=code." };
  if (p.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge))
    return { error: "Falta o PKCE (code_challenge com S256)." };
  return { error: null, client };
}

async function form(p: AuthParams, clientName: string, error?: string, username = ""): Promise<Response> {
  const brand = (await getBranding()).companyName;
  const host = new URL(p.redirect_uri).host;
  const hidden = FIELDS.map((f) => `<input type="hidden" name="${f}" value="${esc(p[f])}">`).join("");
  return page(
    `Ligar o Claude — ${brand}`,
    `<h1>Ligar o Claude ao backoffice</h1>
<p><strong>${esc(clientName)}</strong> (${esc(host)}) pede acesso ao backoffice de <strong>${esc(brand)}</strong> em seu nome.</p>
<ul><li>Vai poder ver e alterar o que a sua conta pode ver e alterar.</li><li>Pode desligar a qualquer momento nas definições de conectores do Claude.</li></ul>
${error ? `<div class="err" role="alert">${esc(error)}</div>` : ""}
<form method="post" autocomplete="on">${hidden}
<label for="u">Nome de utilizador</label><input id="u" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required value="${esc(username)}">
<label for="p">Palavra-passe</label><input id="p" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Autorizar</button></form>`,
    error ? 401 : 200,
  );
}

function paramsFrom(get: (k: string) => string | null): AuthParams {
  const out = {} as AuthParams;
  for (const f of FIELDS) out[f] = (get(f) ?? "").slice(0, 4096);
  return out;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const p = paramsFrom((k) => url.searchParams.get(k));
  const check = await problem(p);
  if (check.error !== null) return errorPage(check.error);
  return form(p, check.client.n);
}

export async function POST(request: Request) {
  const data = await request.formData().catch(() => null);
  if (!data) return errorPage("Formulário inválido.");
  const p = paramsFrom((k) => {
    const v = data.get(k);
    return typeof v === "string" ? v : null;
  });
  const check = await problem(p);
  if (check.error !== null) return errorPage(check.error);
  const username = String(data.get("username") ?? "").trim().slice(0, 64);
  const password = String(data.get("password") ?? "").slice(0, 200);
  const login = await passwordLogin(username, password);
  if ("error" in login) return form(p, check.client.n, login.error, username);

  const code = await newCode(login.session, p.client_id, p.redirect_uri, p.code_challenge);
  const back = new URL(p.redirect_uri);
  back.searchParams.set("code", code);
  if (p.state) back.searchParams.set("state", p.state);
  return new Response(null, { status: 303, headers: { Location: back.toString(), "Cache-Control": "no-store" } });
}
