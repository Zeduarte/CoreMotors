// Cliente Supabase de teste sobre PGlite, mais completo que pglite-client.mjs:
// o que as ferramentas do servidor MCP usam do PostgREST — `or`, `ilike`,
// `not`, contagens (`count: 'exact'`, `head`), relações embebidas nos dois
// sentidos (`car_media(*)`, `cars!inner(make)`) e filtros nelas
// (`cars.vehicle_type`). Corre as migrações verdadeiras e o RLS, como um
// utilizador (`authenticated`) ou com a chave de serviço (`service_role`).
import { asUserFactory } from './pglite.mjs';

export const MAX_ROWS = 1000;

const ident = (s) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw new Error(`identificador inesperado: ${s}`);
  return `"${s}"`;
};

function splitTop(list) {
  const out = []; let depth = 0; let cur = '';
  for (const ch of list) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const singular = (t) => t.replace(/ies$/, 'y').replace(/s$/, '');

/**
 * Uma relação embebida: `cars(...)` a partir de uma tabela com `car_id` é
 * muitos-para-um (um objeto); `car_media(...)` a partir de `cars` é
 * um-para-muitos (uma lista).
 */
function relation(table, rel) {
  const toOne = `${singular(rel)}_id`;
  return { toOne, toMany: `${singular(table)}_id` };
}

function selectList(table, cols, columnsOf) {
  if (!cols || cols.trim() === '*') return { sql: 't.*', inner: [] };
  const inner = [];
  const parts = splitTop(cols).map((c) => {
    const m = c.match(/^([a-z_]+)(!inner)?\((.*)\)$/i);
    if (!m) return c === '*' ? 't.*' : `t.${ident(c)}`;
    const [, rel, isInner, innerList] = m;
    const innerCols = innerList.trim() === '*' ? 'r.*' : splitTop(innerList).map((x) => `r.${ident(x)}`).join(',');
    const { toOne, toMany } = relation(table, rel);
    if (columnsOf(table).includes(toOne)) {
      if (isInner) inner.push({ rel, on: `r.id = t.${ident(toOne)}` });
      return `(select to_jsonb(x) from (select ${innerCols} from public.${ident(rel)} r where r.id = t.${ident(toOne)}) x) as ${ident(rel)}`;
    }
    if (isInner) inner.push({ rel, on: `r.${ident(toMany)} = t.id` });
    return `(select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (select ${innerCols} from public.${ident(rel)} r where r.${ident(toMany)} = t.id) x) as ${ident(rel)}`;
  });
  return { sql: parts.join(', '), inner };
}

export function createRestClient(db, userId, { role = 'authenticated' } = {}) {
  const asUser = asUserFactory(db);
  const cache = new Map();
  let chain = Promise.resolve();
  const run = (sql, params) => {
    const p = chain.then(() => asUser(userId, () => db.query(sql, params), role));
    chain = p.catch(() => {});
    return p;
  };
  let columns = null;
  let jsonColumns = null;
  let primaryKeys = null;
  const columnsOf = (t) => columns?.get(t) ?? [];
  async function loadColumns() {
    if (columns) return;
    const { rows } = await db.query("select table_name t, column_name c, data_type d from information_schema.columns where table_schema='public'");
    columns = new Map();
    jsonColumns = new Set();
    for (const r of rows) {
      columns.set(r.t, [...(columns.get(r.t) ?? []), r.c]);
      if (r.d === 'jsonb' || r.d === 'json') jsonColumns.add(`${r.t}.${r.c}`);
    }
    const pk = await db.query(`select tc.table_name t, string_agg(kcu.column_name, ',') c from information_schema.table_constraints tc
      join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
      where tc.table_schema = 'public' and tc.constraint_type = 'PRIMARY KEY' group by tc.table_name`);
    primaryKeys = new Map(pk.rows.map((r) => [r.t, r.c]));
  }

  function from(table) {
    const where = []; const params = []; const innerFilters = [];
    let mode = 'select'; let cols = '*'; let returning = null; let count = null; let head = false;
    const order = []; let range = null; let single = null; let payload = null; let onConflict = null;
    const param = (v) => { params.push(v); return `$${params.length}`; };
    const col = (c) => {
      if (c.includes('.')) {
        const [rel, field] = c.split('.');
        return { rel, sql: `r.${ident(field)}` };
      }
      return { rel: null, sql: `t.${ident(c)}` };
    };
    const add = (c, cond) => {
      const { rel, sql } = col(c);
      const clause = cond(sql);
      if (rel) innerFilters.push({ rel, clause });
      else where.push(clause);
    };
    const literal = (v) => (v === 'null' ? null : v === 'true' ? true : v === 'false' ? false : v);
    /** Uma condição `col.op.valor` do PostgREST (as que o código usa). */
    function cond(expr) {
      const m = expr.match(/^([a-z_]+(?:\.[a-z_]+)??)\.(not\.)?(eq|neq|ilike|like|is|in|lt|lte|gt|gte)\.(.*)$/i);
      if (!m) throw new Error(`filtro or() não suportado: ${expr}`);
      const [, c, neg, op, raw] = m;
      const { sql } = col(c);
      let out;
      if (op === 'in') out = `${sql} in (${raw.replace(/^\(|\)$/g, '').split(',').map((v) => param(v.trim())).join(',')})`;
      else if (op === 'is') out = `${sql} is ${raw === 'null' ? 'null' : raw === 'true' ? 'true' : 'false'}`;
      else if (op === 'ilike' || op === 'like') out = `${sql}::text ${op} ${param(raw.replace(/\*/g, '%'))}`;
      else out = `${sql} ${{ eq: '=', neq: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' }[op]} ${param(literal(raw))}`;
      return neg ? `not (${out})` : out;
    }
    const api = {
      select(c = '*', o = {}) {
        if (mode === 'select') { cols = c; count = o.count ?? null; head = Boolean(o.head); } else returning = c;
        return api;
      },
      eq(c, v) { add(c, (s) => `${s} = ${param(v)}`); return api; },
      neq(c, v) { add(c, (s) => `${s} <> ${param(v)}`); return api; },
      gt(c, v) { add(c, (s) => `${s} > ${param(v)}`); return api; },
      gte(c, v) { add(c, (s) => `${s} >= ${param(v)}`); return api; },
      lt(c, v) { add(c, (s) => `${s} < ${param(v)}`); return api; },
      lte(c, v) { add(c, (s) => `${s} <= ${param(v)}`); return api; },
      ilike(c, v) { add(c, (s) => `${s}::text ilike ${param(v)}`); return api; },
      is(c, v) { add(c, (s) => `${s} is ${v === null ? 'null' : v ? 'true' : 'false'}`); return api; },
      in(c, vs) { add(c, (s) => (vs.length ? `${s} in (${vs.map(param).join(',')})` : 'false')); return api; },
      not(c, op, v) { add(c, (s) => (op === 'is' ? `${s} is not ${v === null ? 'null' : v}` : `not (${s} ${op === 'eq' ? '=' : op} ${param(v)})`)); return api; },
      or(expr) { where.push(`(${splitTop(expr).map(cond).join(' or ')})`); return api; },
      order(c, o = {}) {
        const nulls = o.nullsFirst === undefined ? '' : o.nullsFirst ? ' nulls first' : ' nulls last';
        order.push(`t.${ident(c)} ${o.ascending === false ? 'desc' : 'asc'}${nulls}`);
        return api;
      },
      range(a, b) { range = [a, b]; return api; },
      limit(n) { range = [0, n - 1]; return api; },
      maybeSingle() { single = 'maybe'; return api; },
      single() { single = 'one'; return api; },
      delete() { mode = 'delete'; return api; },
      update(p) { mode = 'update'; payload = p; return api; },
      insert(rows) { mode = 'insert'; payload = [].concat(rows); return api; },
      upsert(rows, o = {}) { mode = 'upsert'; payload = [].concat(rows); onConflict = o.onConflict ?? null; return api; },
      then(resolve, reject) { return exec().then(resolve, reject); },
    };
    async function exec() {
      await loadColumns();
      const sel = selectList(table, mode === 'select' ? cols : returning ?? '*', columnsOf);
      const exists = sel.inner.map(({ rel, on }) => {
        const extra = innerFilters.filter((f) => f.rel === rel).map((f) => ` and ${f.clause}`).join('');
        return `exists (select 1 from public.${ident(rel)} r where ${on}${extra})`;
      });
      const all = [...where, ...exists];
      const w = all.length ? `where ${all.join(' and ')}` : '';
      // jsonb vai em texto JSON; os arrays de text[] vão como arrays.
      const value = (k, v) => (v !== null && typeof v === 'object' && !(v instanceof Date) && (jsonColumns.has(`${table}.${k}`) || !Array.isArray(v)) ? JSON.stringify(v) : v);
      let sql;
      try {
        if (mode === 'select') {
          const lim = range ? Math.min(range[1] - range[0] + 1, MAX_ROWS) : MAX_ROWS;
          const off = range ? range[0] : 0;
          let total = null;
          if (count) total = Number((await run(`select count(*)::int n from public.${ident(table)} t ${w}`, params)).rows[0].n);
          if (head) return { data: null, count: total, error: null };
          sql = `select to_jsonb(q) j from (select ${sel.sql} from public.${ident(table)} t ${w} ${order.length ? `order by ${order.join(',')}` : ''} limit ${lim} offset ${off}) q`;
          const rows = (await run(sql, params)).rows.map((r) => r.j);
          return finish(rows, total);
        }
        const ret = returning === null ? 't.*' : sel.sql;
        let dml;
        if (mode === 'delete') dml = `delete from public.${ident(table)} t ${w} returning ${ret}`;
        if (mode === 'update') {
          const sets = Object.entries(payload).map(([k, v]) => `${ident(k)} = ${param(value(k, v))}`).join(', ');
          dml = `update public.${ident(table)} t set ${sets} ${w} returning ${ret}`;
        }
        if (mode === 'insert' || mode === 'upsert') {
          const keys = [...new Set(payload.flatMap(Object.keys))];
          const values = payload.map((r) => `(${keys.map((k) => (k in r ? param(value(k, r[k])) : 'default')).join(',')})`).join(',');
          const conflictCols = onConflict ?? primaryKeys.get(table) ?? 'id';
          const conflict = mode === 'upsert'
            ? ` on conflict (${conflictCols.split(',').map((c) => ident(c.trim())).join(',')}) do update set ${keys.map((k) => `${ident(k)} = excluded.${ident(k)}`).join(', ')}`
            : '';
          dml = `insert into public.${ident(table)} as t (${keys.map(ident).join(',')}) values ${values}${conflict} returning ${ret}`;
        }
        sql = `with q as (${dml}) select to_jsonb(q) j from q`;
        const rows = (await run(sql, params)).rows.map((r) => r.j);
        return finish(returning === null ? null : rows, null, rows);
      } catch (e) {
        return { data: null, count: null, error: { code: e.code, message: e.message } };
      }
    }
    function finish(data, total, all = data) {
      if (single) {
        const rows = all ?? [];
        if (rows.length > 1 || (single === 'one' && rows.length !== 1)) {
          return { data: null, count: total, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
        }
        return { data: returning === null && mode !== 'select' ? null : rows[0] ?? null, count: total, error: null };
      }
      return { data, count: total, error: null };
    }
    return api;
  }

  async function rpc(name, args = {}) {
    const keys = Object.keys(args);
    const call = `public.${ident(name)}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(', ')})`;
    try {
      if (!cache.has(name)) {
        const { rows: [info] } = await db.query('select bool_or(proretset) set from pg_proc where proname = $1', [name]);
        cache.set(name, info?.set ?? null);
      }
      const set = cache.get(name);
      if (set === null) return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${name}` } };
      const sql = set ? `select to_jsonb(x) j from ${call} x` : `select to_jsonb(${call}) j`;
      const rows = (await run(sql, keys.map((k) => args[k]))).rows.map((r) => r.j);
      return { data: set ? rows.slice(0, MAX_ROWS) : rows[0], error: null };
    } catch (e) {
      return { data: null, error: { code: e.code, message: e.message } };
    }
  }

  const authAdmin = {
    async createUser({ email }) {
      const id = crypto.randomUUID();
      await db.query('insert into auth.users(id, email) values ($1, $2)', [id, email]);
      return { data: { user: { id, email } }, error: null };
    },
    async deleteUser(id) {
      await db.query('delete from auth.users where id = $1', [id]);
      return { data: {}, error: null };
    },
  };

  return {
    from,
    rpc,
    auth: {
      getUser: async () => ({ data: { user: userId ? { id: userId } : null }, error: null }),
      ...(role === 'service_role' ? { admin: authAdmin } : {}),
    },
    storage: {
      from: () => ({
        upload: async () => ({ data: {}, error: null }),
        remove: async () => ({ data: [], error: null }),
        download: async () => ({ data: null, error: { message: 'sem ficheiros nos testes' } }),
      }),
    },
  };
}
