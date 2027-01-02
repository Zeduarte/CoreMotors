// Service worker da extensão «CoreMotors Partilhas Fast».
//
// A versão simples das partilhas: a página Partilhas → Fast manda, um a um, os
// grupos do lote; para cada um a extensão abre o anúncio, «Partilhar → Grupo»,
// escolhe o grupo e publica, e devolve o resultado. Também lê a lista de grupos
// da conta, procura grupos novos por palavra-chave e adere, e abre a página à
// hora dos horários ou quando há um pedido do telemóvel. Os cliques em cada página do Facebook estão em fb-page.js (o mesmo
// da extensão «CoreMotors Partilhas», copiado por scripts/build-extension.mjs).
//
// Segurança:
//  - Só obedece a sites autorizados no popup («Autorizar este site»); a origem
//    vem do Chrome (sender.origin), não do que a página diz.
//  - Só abre endereços do Facebook.
//  - Várias contas: o email e a palavra-passe de cada conta (se o utilizador os
//    guardar) e a sessão de cada conta onde entrou ficam só aqui, em
//    chrome.storage.local deste Chrome. Nunca são devolvidos à página nem
//    enviados para lado nenhum a não ser o formulário de login do Facebook.

const FB = "https://www.facebook.com";
const VERSION = chrome.runtime.getManifest().version;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isFacebookUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && /(^|\.)facebook\.com$/i.test(u.hostname);
  } catch {
    return false;
  }
}

async function allowedOrigins() {
  const { origins } = await chrome.storage.local.get("origins");
  return Array.isArray(origins) ? origins : [];
}

/** A conta do Facebook aberta neste Chrome (a agir como perfil/página: i_user). */
async function fbUserId() {
  const read = async (name) => {
    try {
      const c = await chrome.cookies.get({ url: FB, name });
      return c && /^\d{1,30}$/.test(c.value) ? c.value : null;
    } catch {
      return null;
    }
  };
  return (await read("i_user")) || (await read("c_user"));
}

// ---------------------------------------------------------------------------
// Mensagens
// ---------------------------------------------------------------------------

let job = null;
/** Até quando o Chrome conta como ocupado depois de um pedido (a pausa entre dois grupos). */
let busyUntil = 0;
const BUSY_AFTER_MS = 30_000;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then(sendResponse, (err) =>
    sendResponse({ ok: false, error: String((err && err.message) || err || "Erro desconhecido.") }),
  );
  return true; // resposta assíncrona
});

async function handle(msg, sender) {
  if (sender.id !== chrome.runtime.id || !sender.tab) return { ok: false, error: "Pedido recusado." };
  let origin = sender.origin;
  if (!origin && sender.url) origin = new URL(sender.url).origin;
  const paired = !!origin && (await allowedOrigins()).includes(origin);

  if (msg && msg.type === "hello") {
    if (!paired) return { ok: true, result: { version: VERSION, paired, fbUserId: null, logins: [], sessions: [] } };
    return {
      ok: true,
      result: {
        version: VERSION,
        paired,
        fbUserId: await fbUserId(),
        // Só os ids: que contas têm login ou sessão guardados (nunca os dados).
        logins: Object.keys(await savedLogins()),
        sessions: Object.keys(await savedSessions()),
        // A meio de um trabalho (deste ou de outro site): um pedido remoto espera.
        busy: !!job || Date.now() < busyUntil,
      },
    };
  }
  if (!paired) return { ok: false, code: "not_paired", error: "Este site não está autorizado na extensão Fast." };
  if (msg.type === "saveLogin") return { ok: true, result: await saveLogin(msg.payload || {}) };
  if (msg.type === "forgetLogin") return { ok: true, result: await forgetLogin(msg.payload || {}) };
  // Os horários não usam o Facebook: respondem mesmo a meio de outro pedido.
  if (msg.type === "setSchedules") return { ok: true, result: await setSchedules(origin, msg.payload || {}) };
  if (msg.type === "setRemote") return { ok: true, result: await setRemote(origin, msg.payload || {}) };
  // O horário ou o pedido remoto terminou: fecha o separador do backoffice que
  // o tick abriu (só esse).
  if (msg.type === "autoDone") {
    const { autoTabId } = await chrome.storage.local.get("autoTabId");
    const remoteTabId = (await remoteTabs())[origin]?.tabId;
    if (autoTabId !== sender.tab.id && remoteTabId !== sender.tab.id) return { ok: true, result: { closed: false } };
    if (autoTabId === sender.tab.id) await chrome.storage.local.remove("autoTabId");
    setTimeout(() => chrome.tabs.remove(sender.tab.id).catch(() => {}), 1500);
    return { ok: true, result: { closed: true } };
  }
  if (job) return { ok: false, error: "A extensão Fast já está a meio de outro pedido. Espere que termine." };

  job = msg.type;
  try {
    if (msg.type === "switchAccount") return { ok: true, result: await switchAccount(msg.payload || {}) };
    if (msg.type === "readPicker") return { ok: true, result: await readPicker(msg.payload || {}) };
    if (msg.type === "share") return { ok: true, result: await share(msg.payload || {}) };
    if (msg.type === "joinFirst") return { ok: true, result: await joinFirst(msg.payload || {}) };
    return { ok: false, error: "Pedido desconhecido." };
  } finally {
    job = null;
    busyUntil = Date.now() + BUSY_AFTER_MS;
  }
}

// ---------------------------------------------------------------------------
// A janela de trabalho
// ---------------------------------------------------------------------------

let work = null; // { tabId, windowId }

function waitComplete(tabId, { checkNow }) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(resolve), 45000); // segue mesmo sem «complete»
    function done(fn, arg) {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      fn(arg);
    }
    function onUpdated(id, info) {
      if (id === tabId && info.status === "complete") done(resolve);
    }
    function onRemoved(id) {
      if (id === tabId) done(reject, new Error("A janela do Facebook foi fechada."));
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    if (checkNow)
      chrome.tabs
        .get(tabId)
        .then((t) => {
          if (t.status === "complete" && !t.pendingUrl && isFacebookUrl(t.url || "")) done(resolve);
        })
        .catch(() => done(reject, new Error("A janela do Facebook foi fechada.")));
  });
}

/** Abre `url` na janela de trabalho (cria-a na primeira vez) e espera que carregue. */
async function openWork(url) {
  if (!isFacebookUrl(url)) throw new Error("Só se abrem endereços do Facebook.");
  if (work) {
    try {
      await chrome.tabs.get(work.tabId);
      await bringToFront();
      const loaded = waitComplete(work.tabId, { checkNow: false });
      await chrome.tabs.update(work.tabId, { url });
      await loaded;
      return work.tabId;
    } catch {
      work = null;
    }
  }
  // Abre onde ficou a última (ex.: no segundo ecrã), sem roubar o foco.
  const { workBounds } = await chrome.storage.local.get("workBounds");
  const b = workBounds && typeof workBounds === "object" ? workBounds : {};
  const size = {
    width: Number.isFinite(b.width) && b.width >= 400 ? b.width : 1280,
    height: Number.isFinite(b.height) && b.height >= 400 ? b.height : 900,
  };
  let win;
  try {
    win = await chrome.windows.create({
      url,
      focused: false,
      ...size,
      ...(Number.isFinite(b.left) && Number.isFinite(b.top) ? { left: b.left, top: b.top } : {}),
    });
  } catch {
    // A posição guardada já não está no ecrã (ex.: o segundo monitor foi
    // desligado) e o Chrome recusa-a («Invalid value for bounds»): esquece-a
    // e abre onde o Chrome escolher.
    await chrome.storage.local.remove("workBounds");
    win = await chrome.windows.create({ url, focused: false, width: 1280, height: 900 });
  }
  work = { tabId: win.tabs[0].id, windowId: win.id };
  await waitComplete(work.tabId, { checkNow: true });
  return work.tabId;
}

/**
 * Garante que a janela do Facebook não está minimizada: uma janela minimizada
 * é abrandada pelo Chrome e a partilha falha a meio. Nunca lhe dá o foco: pode
 * estar a trabalhar no segundo ecrã enquanto se usa o primeiro (tem só de
 * ficar visível, não tapada por outra janela).
 */
async function bringToFront() {
  if (!work) return;
  try {
    const win = await chrome.windows.get(work.windowId);
    if (win.state === "minimized") {
      // Volta ao tamanho normal mas atrás da janela onde está a trabalhar:
      // devolve o foco à janela que o tinha (do Chrome ou de outro programa).
      await chrome.windows.update(work.windowId, { state: "normal", focused: false });
    }
    if (!(await chrome.tabs.get(work.tabId)).active) await chrome.tabs.update(work.tabId, { active: true });
  } catch {
    // A janela foi fechada: openWork cria outra.
  }
}

// Lembra onde está a janela de trabalho (para a próxima abrir no mesmo sítio).
chrome.windows.onBoundsChanged?.addListener((win) => {
  if (!work || win.id !== work.windowId || win.state !== "normal") return;
  chrome.storage.local.set({ workBounds: { left: win.left, top: win.top, width: win.width, height: win.height } });
});

chrome.tabs.onRemoved.addListener((id) => {
  if (work && work.tabId === id) work = null;
});

async function inject(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["fb-page.js"] });
}

async function call(tabId, fn, args = []) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (fn, args) => {
      try {
        return await window.__cmPartilhas[fn](...args);
      } catch (e) {
        return { error: String((e && e.message) || e) };
      }
    },
    args: [fn, args],
  });
  return (res && res.result) || { error: "A página do Facebook não respondeu." };
}

// ---------------------------------------------------------------------------
// Trabalhos
// ---------------------------------------------------------------------------

/**
 * Abre o anúncio, Partilhar → Grupo, e lê a lista dessa janela pela ordem do
 * Facebook: só os grupos onde esta conta pode partilhar.
 */
async function readPicker({ adUrl }) {
  if (!isFacebookUrl(adUrl)) throw new Error("O link do anúncio não é do Facebook.");
  const id = await fbUserId();
  if (!id) throw new Error("Este Chrome não tem sessão no Facebook. Inicie sessão em facebook.com e tente de novo.");
  const tabId = await openWork(adUrl);
  await sleep(2500);
  await inject(tabId);
  await bringToFront();
  const r = await call(tabId, "readPicker");
  if (r.error) throw new Error(r.error);
  if ((await fbUserId()) !== id) throw new Error("A conta do Facebook mudou durante a leitura. Nada foi gravado.");
  return { fbUserId: id, groups: Array.isArray(r.groups) ? r.groups : [] };
}

/** Se depois de «Ver publicação» o separador ficou na publicação do grupo, o link dela. */
async function groupPostUrl(tabId) {
  try {
    const u = new URL((await chrome.tabs.get(tabId)).url || "");
    const m = u.pathname.match(/^\/groups\/([^/]+)\/(?:posts|permalink)\/(\d+)/);
    return isFacebookUrl(u.href) && m ? `https://www.facebook.com/groups/${m[1]}/posts/${m[2]}/` : undefined;
  } catch {
    return undefined;
  }
}

const STATUSES = new Set(["confirmed", "pending", "uncertain", "rate_limited", "failed", "attention"]);

async function share({ adUrl, groupName, groupUrl }) {
  if (!isFacebookUrl(adUrl)) return { status: "failed", reason: "O link do anúncio não é do Facebook.", stop: true };
  if (typeof groupName !== "string" || !groupName.trim())
    return { status: "failed", reason: "Grupo sem nome.", stop: false };
  if (!(await fbUserId()))
    return { status: "attention", reason: "Este Chrome não tem sessão no Facebook. Inicie sessão e volte a tentar.", stop: true };

  for (let attempt = 0; attempt < 2; attempt++) {
    const tabId = await openWork(adUrl);
    await sleep(2500);
    await inject(tabId);
    await bringToFront();
    const r = await call(tabId, "shareToGroup", [groupName.trim(), isFacebookUrl(groupUrl || "") ? groupUrl : null]);
    if (r.retry && attempt === 0) continue;
    if (r.error) return { status: "failed", reason: `Não submetido: ${r.error}`, stop: true };
    if (r.status === "confirmed" && !r.postUrl) r.postUrl = await groupPostUrl(tabId);
    return {
      status: STATUSES.has(r.status) ? r.status : "uncertain",
      reason: String(r.reason || "").slice(0, 1000),
      stop: !!r.stop,
      // O link da publicação no grupo, quando o Facebook o mostrou.
      ...(typeof r.postUrl === "string" && isFacebookUrl(r.postUrl) ? { postUrl: r.postUrl.slice(0, 500) } : {}),
    };
  }
  return { status: "failed", reason: "Não submetido: o botão Publicar não apareceu.", stop: false };
}

// ---------------------------------------------------------------------------
// Procurar grupos e aderir
// ---------------------------------------------------------------------------

function searchUrl(query) {
  return `${FB}/search/groups/?q=${encodeURIComponent(query)}`;
}

function cleanQuery(value) {
  const q = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return q.length >= 2 && q.length <= 80 ? q : null;
}

const JOIN_STATUSES = new Set(["joined", "requested", "questions", "member", "limited", "failed"]);

/** Abre a pesquisa por `query` e adere, um a um, aos primeiros `max` grupos que dão (saltando os conhecidos). */
async function joinFirst({ query, max, skipKeys, skipNames }) {
  const q = cleanQuery(query);
  if (!q) throw new Error("Palavra-chave inválida.");
  const id = await fbUserId();
  if (!id) throw new Error("Este Chrome não tem sessão no Facebook. Inicie sessão em facebook.com e tente de novo.");
  const keys = (Array.isArray(skipKeys) ? skipKeys : []).filter((k) => typeof k === "string" && k.length <= 220).slice(0, 5000);
  const names = (Array.isArray(skipNames) ? skipNames : []).filter((n) => typeof n === "string" && n.length <= 300).slice(0, 5000);
  const tabId = await openWork(searchUrl(q));
  await sleep(2500);
  await inject(tabId);
  await bringToFront();
  const r = await call(tabId, "joinFirst", [Math.max(1, Math.min(50, Number(max) || 5)), keys, names]);
  if (r.error) throw new Error(r.error);
  const results = (Array.isArray(r.results) ? r.results : [])
    .filter((x) => x && typeof x.key === "string" && /^[\w.-]{1,220}$/.test(x.key))
    .map((x) => ({
      key: x.key,
      name: String(x.name || "").slice(0, 300),
      url: typeof x.url === "string" && isFacebookUrl(x.url) ? x.url : null,
      status: JOIN_STATUSES.has(x.status) ? x.status : "failed",
      reason: String(x.reason || "").slice(0, 1000),
    }));
  return { fbUserId: id, results, stop: !!r.stop, reason: String(r.reason || "").slice(0, 1000) };
}

// ---------------------------------------------------------------------------
// Horários automáticos
// ---------------------------------------------------------------------------
//
// A página Partilhas → Fast manda os seus horários (setSchedules). Um alarme
// de minuto a minuto vê se algum está na hora (hora de Lisboa) e abre a página
// Fast desse site com ?auto=<id>: é ela que faz o trabalho e o grava. Precisa do Chrome aberto; um horário que passou com o Chrome fechado
// ainda corre se o Chrome abrir até 2 horas depois.

const LATE_MINUTES = 120;

/** Dia da semana (0 = domingo), minutos do dia e data «AAAA-MM-DD», em Lisboa. */
function lisbonNow(date) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Lisbon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(date))
    parts[p.type] = p.value;
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  return { weekday, minutes: Number(parts.hour) * 60 + Number(parts.minute), day: `${parts.year}-${parts.month}-${parts.day}` };
}

/** O horário está na hora agora (e ainda não correu hoje)? */
function isDue(item, now, ranOn) {
  if (!item || !item.enabled || !Array.isArray(item.weekdays) || !item.weekdays.includes(now.weekday)) return false;
  const m = /^(\d{2}):(\d{2})$/.exec(item.at || "");
  if (!m) return false;
  const at = Number(m[1]) * 60 + Number(m[2]);
  return now.minutes >= at && now.minutes <= at + LATE_MINUTES && ranOn !== now.day;
}

function cleanSchedule(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" && /^[0-9a-f-]{36}$/i.test(raw.id) ? raw.id : null;
  const at = typeof raw.at === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.at) ? raw.at : null;
  const weekdays = Array.isArray(raw.weekdays) ? raw.weekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : [];
  if (!id || !at || !weekdays.length) return null;
  return { id, at, weekdays, enabled: raw.enabled !== false };
}

async function setSchedules(origin, { items }) {
  const list = (Array.isArray(items) ? items : []).map(cleanSchedule).filter(Boolean).slice(0, 50);
  await chrome.storage.local.set({ schedules: list.length ? { origin, items: list } : null });
  return { saved: list.length };
}

async function tick() {
  // Mesmo ocupado pergunta pelos pedidos: é também o sinal de «computador ligado».
  const remote = await pingRemotes();
  if (job) return;
  if (await openDueSchedule()) return; // um de cada vez: o resto na próxima volta
  if (remote && Date.now() >= busyUntil) await openRemote(remote);
}

/** Abre a página do horário que está na hora; true se abriu. */
async function openDueSchedule() {
  const { schedules, ranOn = {} } = await chrome.storage.local.get(["schedules", "ranOn"]);
  if (!schedules || !(await allowedOrigins()).includes(schedules.origin)) return false;
  const now = lisbonNow(new Date());
  for (const item of schedules.items || []) {
    if (!isDue(item, now, ranOn[item.id])) continue;
    ranOn[item.id] = now.day;
    await chrome.storage.local.set({ ranOn });
    // A página do backoffice faz o trabalho, mas abre em segundo plano (sem
    // ficar à frente nem roubar o foco) e fecha-se no fim (autoDone): à vista
    // fica só a janela do Facebook a partilhar.
    const tab = await chrome.tabs.create({
      url: `${schedules.origin}/admin/partilhas/fast?auto=${encodeURIComponent(item.id)}`,
      active: false,
    });
    await chrome.storage.local.set({ autoTabId: tab.id });
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Partilhar remotamente
// ---------------------------------------------------------------------------
//
// Do telemóvel, «Partilhar remotamente» deixa um pedido na base de dados do
// site. A página Partilhas deste Chrome entrega à extensão (setRemote) o
// endereço dessa base de dados e a chave deste Chrome; o tick pergunta se há
// pedidos e, se houver, abre a página com ?remoto=<id>: é ela, com a sessão do
// backoffice, que fica com o pedido e faz as partilhas. A chave só serve para
// perguntar. Cada site (ex.: dois stands no mesmo Chrome) fica à parte.

const REMOTE_RETRY_MS = 2 * 60_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function setRemote(origin, { url, anonKey, key }) {
  let base = null;
  try {
    const u = new URL(url);
    if (u.protocol === "https:" || (u.protocol === "http:" && /^(localhost|127\.0\.0\.1)$/.test(u.hostname))) base = u.origin;
  } catch {}
  if (!base || typeof anonKey !== "string" || !anonKey || anonKey.length > 2000 || !UUID.test(key || ""))
    throw new Error("Dados da partilha remota inválidos.");
  const { remotes } = await chrome.storage.local.get("remotes");
  await chrome.storage.local.set({ remotes: { ...(remotes || {}), [origin]: { url: base, anonKey, key } } });
  return { saved: true };
}

/** Dá sinal de vida a cada site autorizado; devolve o primeiro pedido à espera, se houver. */
async function pingRemotes() {
  const { remotes } = await chrome.storage.local.get("remotes");
  const allowed = await allowedOrigins();
  const list = Object.entries(remotes || {}).filter(([origin]) => allowed.includes(origin));
  const found = await Promise.all(
    list.map(async ([origin, r]) => {
      try {
        const res = await fetch(`${r.url}/rest/v1/rpc/fb_fast_remote_ping`, {
          method: "POST",
          headers: { apikey: r.anonKey, "Content-Type": "application/json" },
          body: JSON.stringify({ p_key: r.key }),
          credentials: "omit",
          signal: AbortSignal.timeout(15_000),
        });
        const id = res.ok ? await res.json() : null;
        return UUID.test(id || "") ? { origin, id } : null;
      } catch {
        return null; // sem rede: pergunta outra vez na próxima volta
      }
    }),
  );
  return found.find(Boolean) || null;
}

/** Os separadores abertos para pedidos, por site (só até o Chrome fechar: depois os ids já são de outros). */
async function remoteTabs() {
  const { remoteTabs } = (await chrome.storage.session?.get("remoteTabs")) || {};
  return remoteTabs || {};
}

async function openRemote({ origin, id }) {
  const tabs = await remoteTabs();
  const last = tabs[origin];
  if (last) {
    // Ainda aberto: está a trabalhar, ou parou no login do backoffice. Abrir
    // mais um de cada vez enchia o Chrome de separadores.
    const open = await chrome.tabs.get(last.tabId).then(() => true, () => false);
    if (open) return;
    if (last.id === id && Date.now() - last.at < REMOTE_RETRY_MS) return;
  }
  const tab = await chrome.tabs.create({
    url: `${origin}/admin/partilhas/fast?remoto=${encodeURIComponent(id)}`,
    active: false,
  });
  await chrome.storage.session.set({ remoteTabs: { ...tabs, [origin]: { tabId: tab.id, id, at: Date.now() } } });
}

if (chrome.alarms) {
  // De 30 em 30 segundos (os Chromes antigos arredondam para 1 minuto).
  chrome.alarms.create("cm-fast-tick", { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === "cm-fast-tick") void tick();
  });
}

// ---------------------------------------------------------------------------
// Várias contas: login guardado, sessão de cada conta e mudar de conta
// ---------------------------------------------------------------------------

const PROFILE_ID = /^[0-9a-f-]{36}$/i;
const FB_ID = /^\d{1,30}$/;
/** Os cookies que fazem a sessão (os do browser, como datr, ficam: o Facebook reconhece o aparelho). */
const SESSION_COOKIES = ["c_user", "xs", "fr", "i_user"];
const LOGIN_URL = "https://www.facebook.com/login/";
const LOGIN_WAIT_MS = 5 * 60_000;

async function savedLogins() {
  const { logins } = await chrome.storage.local.get("logins");
  return logins && typeof logins === "object" ? logins : {};
}
async function savedSessions() {
  const { sessions } = await chrome.storage.local.get("sessions");
  return sessions && typeof sessions === "object" ? sessions : {};
}

async function saveLogin({ profileId, email, password }) {
  if (typeof profileId !== "string" || !PROFILE_ID.test(profileId)) throw new Error("Conta inválida.");
  if (email != null && (typeof email !== "string" || email.length > 200)) throw new Error("Email inválido.");
  if (typeof password !== "string" || !password || password.length > 200) throw new Error("Escreva a palavra-passe da conta.");
  const logins = await savedLogins();
  logins[profileId] = { email: (email || "").trim(), password, savedAt: new Date().toISOString() };
  await chrome.storage.local.set({ logins });
  return { saved: true };
}

async function forgetLogin({ profileId, fbUserId: fb }) {
  const logins = await savedLogins();
  if (typeof profileId === "string") delete logins[profileId];
  const sessions = await savedSessions();
  if (typeof fb === "string") delete sessions[fb];
  await chrome.storage.local.set({ logins, sessions });
  return { forgotten: true };
}

function cookieUrl(c) {
  return `https://${c.domain.replace(/^\./, "")}${c.path || "/"}`;
}

async function sessionCookies() {
  const all = await chrome.cookies.getAll({ domain: "facebook.com" });
  return all.filter((c) => SESSION_COOKIES.includes(c.name));
}

/** Guarda a sessão da conta aberta agora (só de contas do backoffice), para voltar a ela sem palavra-passe. */
async function snapshotSession(id, known) {
  if (!id || !known.includes(id)) return;
  const cookies = await sessionCookies();
  if (!cookies.some((c) => c.name === "c_user")) return;
  const sessions = await savedSessions();
  sessions[id] = cookies.map((c) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    hostOnly: c.hostOnly,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
    expirationDate: c.expirationDate,
  }));
  await chrome.storage.local.set({ sessions });
}

/** Sai da conta neste Chrome (só apaga os cookies da sessão; não termina as sessões no servidor). */
async function clearSession() {
  for (const c of await sessionCookies()) {
    try {
      await chrome.cookies.remove({ url: cookieUrl(c), name: c.name, storeId: c.storeId });
    } catch {
      // segue
    }
  }
}

async function restoreSession(cookies) {
  for (const c of cookies) {
    const details = {
      url: cookieUrl(c),
      name: c.name,
      value: c.value,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
    };
    if (!c.hostOnly) details.domain = c.domain;
    if (c.expirationDate) details.expirationDate = c.expirationDate;
    try {
      await chrome.cookies.set(details);
    } catch {
      // segue: a verificação abaixo diz se a sessão voltou
    }
  }
}

const BLOCKED_URL = /\/(login|checkpoint|two_step_verification|two_factor|recover)/i;

/** Abre o Facebook e vê se a sessão é mesmo da conta `want` (o Facebook apaga uma sessão terminada). */
async function sessionIsLive(want) {
  const tabId = await openWork(`${FB}/`);
  await sleep(2500);
  const tab = await chrome.tabs.get(tabId);
  return (await fbUserId()) === want && !BLOCKED_URL.test(tab.url || "");
}

/**
 * Corre na página de login do Facebook. Há dois ecrãs:
 *  - o formulário clássico (email + palavra-passe);
 *  - a lista «Iniciar sessão no Facebook» com as contas que este Chrome já
 *    usou: clica na conta pelo nome e, na janela que abre, põe só a
 *    palavra-passe. Se a conta não estiver na lista, «Usar outro perfil» leva
 *    ao formulário com email.
 * `names`: o nome da conta como aparece no Facebook (e outros a tentar).
 */
async function fillLoginForm(email, password, names, byEmail) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (t) =>
    String(t || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== "hidden" && st.display !== "none";
  };
  const textOf = (el) => (el.innerText || el.textContent || "").trim();
  const clickables = () =>
    [...document.querySelectorAll('button, a, [role="button"], [role="link"], [role="menuitem"], [tabindex="0"]')].filter(visible);
  const byText = (re) => clickables().find((b) => re.test(textOf(b)));
  const setValue = async (el, v) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    el.focus();
    set.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(300);
  };
  const passField = () =>
    [...document.querySelectorAll('input[type="password"], input[name="pass"]')].find(visible) || null;
  const emailField = () =>
    [...document.querySelectorAll('input[name="email"], input[type="email"], input[autocomplete="username"], input[type="text"]')]
      .filter(visible)
      .find((el) => el.type !== "password" && el.type !== "search") || null;
  const SUBMIT = /^(iniciar sess[aã]o|entrar|log in|login|continuar|continue|seguinte|next)$/i;

  async function submit(pass) {
    const scope = pass.closest('form, [role="dialog"]') || document;
    const inScope = [...scope.querySelectorAll('button, [role="button"], input[type="submit"]')].filter(visible);
    const btn =
      inScope.find((b) => b.matches('button[name="login"], [type="submit"]')) ||
      inScope.find((b) => SUBMIT.test(textOf(b) || b.value || b.getAttribute("aria-label") || "")) ||
      document.querySelector('button[name="login"]');
    if (btn) btn.click();
    else if (pass.form) pass.form.requestSubmit();
    else pass.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
  }

  async function classic() {
    const user = emailField();
    const pass = passField();
    if (!pass) return { error: "Não encontrei o campo da palavra-passe no Facebook." };
    if (user && (!String(user.value || "").trim() || (email && String(user.value).trim().toLowerCase() !== email.toLowerCase()))) {
      if (!email) return { error: "O Facebook pediu o email desta conta, mas ela não tem email guardado. Guarde o email no backoffice (⚙ da conta)." };
      await setValue(user, email);
    }
    // Só com a palavra-passe (conta já escolhida pelo Facebook): pelo email não se arrisca a conta errada.
    if (byEmail && !user) return null;
    await setValue(pass, password);
    await submit(pass);
    return { ok: true, via: "form" };
  }

  // Aviso dos cookies.
  const consent = /^(decline optional cookies|recusar cookies opcionais|only allow essential cookies|permitir apenas cookies essenciais|allow all cookies|permitir todos os cookies|aceitar todos os cookies)$/i;
  const c = byText(consent);
  if (c) {
    c.click();
    await wait(1200);
  }

  const wanted = (Array.isArray(names) ? names : []).map(norm).filter(Boolean);
  const OTHER = /^(usar outro perfil|use another profile|usar outra conta|use another account|iniciar sess[aã]o noutra conta|log in to another account|log into another account|n[aã]o [eé]s tu\??|not you\??|mudar de conta|switch accounts?)$/i;

  // Pelo email: «Usar outro perfil» até aparecer o formulário com email.
  async function viaOther() {
    const other = byText(OTHER);
    if (!other) return null;
    other.click();
    for (let j = 0; j < 20 && !(passField() && emailField()); j++) await wait(500);
    if (passField()) return (await classic()) || { error: "O Facebook só pediu a palavra-passe e não o email." };
    return { error: "Abri «Usar outro perfil», mas o formulário de login não apareceu." };
  }

  for (let i = 0; i < 20; i++) {
    // 1. A janela só com a palavra-passe (conta já escolhida) ou o formulário clássico.
    if (passField()) {
      const r = await classic();
      if (r) return r;
      const o = await viaOther();
      if (o) return o;
      await wait(500);
      continue;
    }
    if (byEmail && email) {
      const o = await viaOther();
      if (o) return o;
      await wait(500);
      continue;
    }

    // 2. A lista de contas guardadas: procura a conta pelo nome.
    if (wanted.length) {
      const hits = clickables()
        .map((el) => {
          const lines = textOf(el).split("\n").map(norm).filter(Boolean);
          return { el, lines, area: el.getBoundingClientRect().width * el.getBoundingClientRect().height };
        })
        .filter((x) => x.lines.length && x.lines.length <= 3 && wanted.includes(x.lines[0]))
        .sort((x, y) => x.area - y.area);
      // Cada conta da lista conta uma vez (o nome e a linha à volta dele são a mesma).
      const rows = hits.filter((x) => !hits.some((y) => y !== x && y.el.contains(x.el)));
      if (rows.length > 1) {
        // Duas contas com o mesmo nome: não se escolhe ao calhas.
        if (!email)
          return { error: `Há ${rows.length} contas chamadas «${rows[0].lines[0]}» na lista do Facebook. Guarde o email desta conta (⚙) para o Fast entrar pelo email.` };
        const o = await viaOther();
        if (o) return o;
        return { error: `Há ${rows.length} contas com este nome na lista do Facebook e não encontrei «Usar outro perfil».` };
      }
      // a linha inteira (nome + seta) é a área maior que só tem o nome; serve qualquer uma
      const hit = hits.pop();
      if (hit) {
        hit.el.click();
        for (let j = 0; j < 20; j++) {
          await wait(500);
          if (passField()) return (await classic()) || { error: "O Facebook não pediu a palavra-passe." };
          if (!document.body.contains(hit.el) && !document.querySelector('[role="dialog"]')) break;
        }
        // Entrou sem pedir palavra-passe (o Facebook lembrou-se dela) ou mudou de página.
        return { ok: true, via: "chooser" };
      }
    }

    // 3. A conta não está na lista: «Usar outro perfil» → formulário com email.
    if (i >= 2) {
      const o = await viaOther();
      if (o) return o;
    }
    await wait(500);
  }
  return { error: "Não encontrei a conta na página de login do Facebook (nem o formulário)." };
}

/** Texto de erro do Facebook no login (palavra-passe errada, conta não encontrada). */
function loginErrorText() {
  const t = (document.body && document.body.innerText) || "";
  const m = t.match(/[^\n]*(password (that )?you('ve)? entered is incorrect|incorrect password|wrong password|palavra-passe (que introduziste )?(está )?incorreta|palavra-passe errada|isn't connected to an account|não está associad[oa] a nenhuma conta)[^\n]*/i);
  return m ? m[0].trim().slice(0, 200) : null;
}

async function passwordLogin(login, names, byEmail = false) {
  await clearSession();
  const tabId = await openWork(LOGIN_URL);
  await sleep(1500);
  const [filled] = await chrome.scripting.executeScript({
    target: { tabId },
    func: fillLoginForm,
    args: [login.email || "", login.password, byEmail ? [] : names, byEmail],
  });
  const f = (filled && filled.result) || {};
  if (f.error) throw new Error(f.error);
  const until = Date.now() + LOGIN_WAIT_MS;
  let askedUser = false;
  while (Date.now() < until) {
    await sleep(2000);
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      throw new Error("A janela do Facebook foi fechada antes de entrar na conta.");
    }
    const url = tab.url || "";
    const id = await fbUserId();
    if (id && !BLOCKED_URL.test(url)) return id;
    if (/\/(checkpoint|two_step_verification|two_factor)/i.test(url)) {
      // Código de dois fatores ou confirmação: quem está ao computador completa na janela.
      // Aqui é preciso alguém: põe a janela à frente (só desta vez).
      if (!askedUser && work) await chrome.windows.update(work.windowId, { focused: true, state: "normal" }).catch(() => {});
      askedUser = true;
      continue;
    }
    if (/\/login/i.test(url) && tab.status === "complete") {
      try {
        const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: loginErrorText });
        if (res && res.result) throw new Error(`O Facebook recusou o login: ${res.result}`);
      } catch (e) {
        if (e instanceof Error && e.message.startsWith("O Facebook recusou")) throw e;
      }
    }
  }
  throw new Error(
    askedUser
      ? "O Facebook pediu uma confirmação (código ou verificação) que não foi completada a tempo. Complete-a na janela do Facebook e tente de novo."
      : "Não consegui entrar na conta. Veja a janela do Facebook e confirme o email e a palavra-passe.",
  );
}

/**
 * Põe este Chrome na conta do perfil `profileId`:
 *  1. já está nela → nada a fazer;
 *  2. há a sessão guardada dessa conta → repõe-a (sem palavra-passe);
 *  3. senão, sai da conta atual e entra com o email e a palavra-passe guardados.
 * Antes de sair guarda a sessão da conta atual (se for uma das do backoffice).
 */
async function switchAccount({ profileId, fbUserId: want, known, names }) {
  if (typeof profileId !== "string" || !PROFILE_ID.test(profileId)) throw new Error("Conta inválida.");
  if (want != null && (typeof want !== "string" || !FB_ID.test(want))) throw new Error("Conta do Facebook inválida.");
  const cleanNames = (Array.isArray(names) ? names : []).filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().slice(0, 100)).slice(0, 5);
  const knownIds = (Array.isArray(known) ? known : []).filter((x) => typeof x === "string" && FB_ID.test(x)).slice(0, 50);
  if (want) knownIds.push(want);

  const cur = await fbUserId();
  if (cur && want && cur === want) return { fbUserId: cur, how: "already" };
  const login = (await savedLogins())[profileId];
  const saved = want ? (await savedSessions())[want] : null;
  if (!login && !saved)
    throw new Error("Esta conta não tem login guardado. Guarde o email e a palavra-passe dela (ou entre nela à mão no Facebook).");

  await snapshotSession(cur, knownIds);
  const previous = cur ? await sessionCookies() : [];

  if (saved) {
    await clearSession();
    await restoreSession(saved);
    if (await sessionIsLive(want)) return { fbUserId: want, how: "session" };
  }
  if (!login) {
    // A sessão guardada já não serve e não há palavra-passe: volta à conta de antes.
    await clearSession();
    await restoreSession(previous);
    const sessions = await savedSessions();
    delete sessions[want];
    await chrome.storage.local.set({ sessions });
    throw new Error("A sessão guardada desta conta terminou. Guarde o email e a palavra-passe dela para o Fast voltar a entrar.");
  }
  let id = await passwordLogin(login, cleanNames);
  if (want && id !== want && login.email) {
    // Na lista do Facebook clicou noutra conta (ex.: duas com o mesmo nome): sai e entra pelo email.
    id = await passwordLogin(login, cleanNames, true);
  }
  if (want && id !== want)
    throw new Error(
      login.email
        ? `O email guardado entra na conta do Facebook ${id}, mas esta conta do Fast está ligada à ${want}. Se a ${id} é a certa, abra o ⚙ da conta e carregue em «Usar a conta aberta neste Chrome»; senão corrija o email.`
        : `Entrou na conta do Facebook ${id}, mas esta conta do Fast é a ${want} (há contas com o mesmo nome na lista do Facebook?). Guarde o email desta conta no ⚙ para o Fast entrar pelo email.`,
    );
  await snapshotSession(id, [id]);
  return { fbUserId: id, how: "login" };
}
