import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createLoader } from './support/load-ts.mjs';

/**
 * Com sessão mas sem perfil legível, o backoffice mandava para `/admin/login`
 * e o middleware devolvia ao `/admin` (há sessão): o browser desistia com
 * ERR_TOO_MANY_REDIRECTS e ninguém via a causa.
 */

function queries({ user = { id: 'u-1' }, authError = null, profile = null, error = null } = {}) {
  const warns = [];
  const load = createLoader({
    '@/lib/supabase/server': {
      createClient: async () => ({
        auth: { getUser: async () => ({ data: { user }, error: authError }) },
        from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: profile, error }) }) }) }),
      }),
    },
    '@/lib/vehicle-context': { getAdminVehicleTypes: async () => [], getAllowedVehicleTypes: async () => [] },
  });
  const mod = load('src/lib/admin-queries.ts');
  const wrap = (fn) => async () => {
    const real = console.warn;
    console.warn = (...a) => warns.push(a.join(' '));
    try { return await fn(); } finally { console.warn = real; }
  };
  return { read: wrap(mod.readCurrentProfile), get: wrap(mod.getCurrentProfile), warns };
}

test('perfil: lido, por ler (erro do Supabase), inexistente ou sem sessão — cada um diz-se', async () => {
  const ok = queries({ profile: { id: 'u-1', role: 'admin' } });
  assert.deepEqual(await ok.read(), { signedIn: true, profile: { id: 'u-1', role: 'admin' }, problem: null });
  assert.deepEqual(await ok.get(), { id: 'u-1', role: 'admin' });

  const denied = queries({ error: { code: '42501', message: 'permission denied for table profiles' } });
  const r = await denied.read();
  assert.equal(r.signedIn, true);
  assert.equal(r.profile, null);
  assert.match(r.problem, /42501/);
  assert.match(r.problem, /permission denied for table profiles/);
  assert.equal(await denied.get(), null);
  assert.ok(denied.warns.some((w) => /42501/.test(w)), 'o erro fica nos logs do Netlify');

  const missing = queries({ profile: null });
  assert.deepEqual(await missing.read(), { signedIn: true, profile: null, problem: 'sem-perfil' });

  const anon = queries({ user: null, authError: { code: 'session_not_found', status: 403 } });
  assert.deepEqual(await anon.read(), { signedIn: false, profile: null, problem: 'session_not_found' });
});

function middleware(user) {
  const load = createLoader({
    '@supabase/ssr': { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user } }) } }) },
    'next/server': {
      NextResponse: {
        next: () => ({ kind: 'next', cookies: { set() {} } }),
        redirect: (url) => ({ kind: 'redirect', to: `${url.pathname}${url.search}` }),
      },
    },
  });
  const { updateSession } = load('src/lib/supabase/middleware.ts');
  return (path) => {
    const url = new URL(path, 'https://stand.test');
    const nextUrl = Object.assign(new URL(url), { clone: () => new URL(url) });
    return updateSession({ nextUrl, cookies: { getAll: () => [], set() {} } });
  };
}

test('middleware: com sessão, o login volta ao /admin — menos quando o perfil não se lê (sem ciclo)', async () => {
  const run = middleware({ id: 'u-1' });
  assert.deepEqual(await run('/admin/login'), { kind: 'redirect', to: '/admin' });
  assert.equal((await run('/admin/login?erro=perfil')).kind, 'next');
  const anon = middleware(null);
  assert.deepEqual(await anon('/admin'), { kind: 'redirect', to: '/admin/login?redirect=%2Fadmin' });
});

function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}

test('sem perfil, nenhuma página nem guarda manda para o login simples (fazia o ciclo)', () => {
  const sources = [...files('src/app/admin/(dashboard)'), 'src/lib/guard.ts'];
  for (const f of sources) {
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /redirect\("\/admin\/login"\)/, `${f} ainda faz redirect("/admin/login")`);
  }
  const { PROFILE_PROBLEM_LOGIN } = createLoader()('src/lib/login-problem.ts');
  assert.equal(PROFILE_PROBLEM_LOGIN, '/admin/login?erro=perfil');
  assert.match(readFileSync('src/app/admin/(dashboard)/layout.tsx', 'utf8'), /PROFILE_PROBLEM_LOGIN/);
  const login = readFileSync('src/app/admin/login/page.tsx', 'utf8');
  assert.match(login, /readCurrentProfile/);
  assert.match(login, /logout/);
});
