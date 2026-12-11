import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import type { Database } from "./database.types";
import { PROFILE_PROBLEM_PARAM, PROFILE_PROBLEM_VALUE } from "@/lib/login-problem";
import { sessionUserId } from "./session-user";

/**
 * Middleware de sessão: refresca o token do Supabase em cada request e protege
 * as rotas `/admin/*` (excepto o login). Não autenticados → `/admin/login`.
 */
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // IMPORTANTE: não colocar código entre createServerClient e a leitura da
  // sessão (é ela que refresca o token). `sessionUserId` valida o token aqui
  // mesmo (chaves ES256), sem ir ao servidor de autenticação em cada pedido.
  const { id } = await sessionUserId(supabase.auth);
  const user = id ? { id } : null;

  const { pathname } = request.nextUrl;
  const isAdmin = pathname.startsWith("/admin");
  const isLogin = pathname === "/admin/login";
  // O link de convite abre-se sem sessão: é aí que a pessoa define a
  // palavra-passe. A página valida o token (só um segmento, sem subcaminhos).
  const isInvite = /^\/admin\/convite\/[^/]+$/.test(pathname);

  // Rota de admin sem sessão → login.
  if (isAdmin && !isLogin && !isInvite && !user) {
    // O destino leva os filtros (ex.: /admin/carros?tipo=motas): depois de
    // entrar, volta-se exatamente onde se estava.
    const url = request.nextUrl.clone();
    url.pathname = "/admin/login";
    url.search = "";
    url.searchParams.set("redirect", `${pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(url);
  }

  // Já autenticado a tentar ver o login → dashboard. Menos quando foi o
  // backoffice que o mandou para lá por não conseguir ler o perfil: voltar ao
  // `/admin` fazia um ciclo (ERR_TOO_MANY_REDIRECTS). O login diz a causa.
  const profileProblem =
    request.nextUrl.searchParams.get(PROFILE_PROBLEM_PARAM) === PROFILE_PROBLEM_VALUE;
  if (isLogin && user && !profileProblem) {
    const url = request.nextUrl.clone();
    url.pathname = "/admin";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return response;
}
