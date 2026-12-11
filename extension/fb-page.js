// Injetado nas páginas do Facebook pela extensão: lê a lista de grupos e faz
// a partilha de um anúncio num grupo, com os cliques que uma pessoa faria.
//
// O Facebook muda a interface sem aviso. Quando um passo não é reconhecido,
// pára e diz porquê; nunca afirma que publicou sem ver a confirmação, e nunca
// tenta contornar verificações, limites ou a aprovação dos administradores.
(() => {
  if (window.__cmPartilhas) return;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) =>
    String(s || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLocaleLowerCase("pt-PT")
      .replace(/\s+/g, " ")
      .trim();
  /** Só letras e números: os emojis e a pontuação não contam para comparar nomes. */
  const key = (s) => norm(s).replace(/[^a-z0-9]+/g, " ").trim();

  const CLICKABLE =
    'button,[role="button"],[role="menuitem"],[role="menuitemradio"],[role="option"],[role="radio"],[role="link"],a[href],[role="listitem"],[role="row"],[role="gridcell"],[role="checkbox"],[tabindex="0"]';

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) !== 0;
  }
  const text = (el) => (el.innerText || el.textContent || "").replace(/[ \t]+/g, " ").trim();
  const firstLine = (el) => text(el).split("\n").map((s) => s.trim()).filter(Boolean)[0] || "";
  const label = (el) => (el.getAttribute("aria-label") || firstLine(el)).trim();
  const clickables = (root) => [...(root || document).querySelectorAll(CLICKABLE)].filter(isVisible);
  const bodyText = () => ((document.body && document.body.innerText) || "").toLocaleLowerCase("pt-PT");
  const area = (el) => {
    const r = el.getBoundingClientRect();
    return r.width * r.height;
  };

  /**
   * As janelas abertas, a mais recente primeiro. O Facebook deixa às vezes
   * restos visíveis por cima da janela verdadeira (ex.: um cabeçalho vazio
   * «Criar publicação»), por isso as janelas sem nada clicável além de
   * fechar/retroceder ficam para o fim.
   */
  function dialogs() {
    const all = [...document.querySelectorAll('[role="dialog"]')].filter(isVisible).reverse();
    const useful = (d) => clickables(d).length > 3;
    return [...all.filter(useful), ...all.filter((d) => !useful(d))];
  }
  function topDialog() {
    return dialogs()[0] || null;
  }
  /** O primeiro resultado de `fn` nas janelas abertas (nunca na página por trás). */
  function inDialogs(fn) {
    for (const d of dialogs()) {
      const v = fn(d);
      if (v) return v;
    }
    return null;
  }

  async function waitFor(fn, ms = 20000, step = 250) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  }

  function isEnabled(el) {
    return !el.disabled && el.getAttribute("aria-disabled") !== "true";
  }

  function click(el) {
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    const base = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    el.dispatchEvent(new PointerEvent("pointerover", { ...base, pointerType: "mouse" }));
    el.dispatchEvent(new PointerEvent("pointerdown", { ...base, pointerType: "mouse", buttons: 1 }));
    el.dispatchEvent(new MouseEvent("mousedown", { ...base, buttons: 1 }));
    el.dispatchEvent(new PointerEvent("pointerup", { ...base, pointerType: "mouse" }));
    el.dispatchEvent(new MouseEvent("mouseup", base));
    el.dispatchEvent(new MouseEvent("click", base));
  }

  function typeInto(el, value) {
    el.focus();
    if (el.isContentEditable) {
      document.execCommand("selectAll", false);
      document.execCommand("insertText", false, value);
      return;
    }
    if (typeof el.select === "function") el.select();
    const ok = document.execCommand("insertText", false, value);
    if (!ok || el.value !== value) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function clearField(el) {
    el.focus();
    if (typeof el.select === "function") el.select();
    document.execCommand("delete", false);
    if (el.value) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(el, "");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  /** O elemento com scroll que contém `el` (a lista de grupos da janela). */
  function scrollParent(el) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const oy = getComputedStyle(p).overflowY;
      if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight + 20) return p;
    }
    return null;
  }

  // ---- Situações em que se pára -------------------------------------------

  const LIMIT =
    /we limit how often you can (post|comment|do other things)|we limit how often.{0,120}(post|comment)|limitamos a frequ[eê]ncia.{0,160}(publicar|comentar|publica[cç][oõ]es)|limite tempor[aá]rio.{0,100}(publica[cç][oõ]es|publicar|comentar)|you('|’)re temporarily blocked|est[aá]s temporariamente bloquead/i;
  const CHECK =
    /captcha|security check|verifica[cç][aã]o de seguran[cç]a|confirm that you.?re human|confirma que [ée]s uma pessoa|two-factor|autentica[cç][aã]o de dois fatores|c[oó]digo de confirma[cç][aã]o/i;
  const postingLimit = () => LIMIT.test(bodyText());
  const needsCheck = () => CHECK.test(bodyText());
  function loggedOut() {
    if (/\/(login|checkpoint|recover)/i.test(location.pathname)) return true;
    return !!document.querySelector('input[name="pass"]') && !!document.querySelector('input[name="email"]');
  }
  const LIMIT_REASON =
    "O Facebook limitou temporariamente a frequência de publicações. A fila parou: espere até o Facebook voltar a permitir e verifique este grupo antes de tentar de novo.";

  // ---- Ler a lista de grupos ------------------------------------------------

  const GENERIC = new Set([
    "groups", "grupos", "view group", "ver grupo", "visitar grupo", "see more", "ver mais", "choose a group",
    "selecionar grupo", "escolher grupo", "search groups", "pesquisar grupos", "partilhar num grupo",
    "share to a group", "publicar", "partilhar", "share", "post", "cancelar", "cancel", "close", "fechar",
  ]);

  function cleanGroupName(value) {
    const line = String(value || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || "";
    if (line.length < 2 || line.length > 200) return "";
    if (GENERIC.has(line.toLocaleLowerCase("pt-PT"))) return "";
    if (/^(search|pesquisar|choose|selecionar|create post|criar publica|última atividade|ultima atividade|last active|you last visited|visitaste)/i.test(line))
      return "";
    return line;
  }

  async function scanGroups() {
    if (loggedOut()) return { error: "O Facebook pediu para iniciar sessão. Inicie sessão e tente de novo." };
    if (needsCheck()) return { error: "O Facebook pediu uma verificação. Conclua-a na janela do Facebook e tente de novo." };
    await waitFor(() => document.querySelector('[role="main"] a[href*="/groups/"]'), 20000);

    const found = new Map();
    let stable = 0;
    let lastHeight = 0;
    for (let round = 0; round < 150; round++) {
      const before = found.size;
      const main = document.querySelector('[role="main"]') || document.body;
      for (const a of main.querySelectorAll('a[href*="/groups/"]')) {
        if (!isVisible(a)) continue;
        let u;
        try {
          u = new URL(a.href);
        } catch {
          continue;
        }
        const parts = u.pathname.split("/").filter(Boolean);
        if (parts[0] !== "groups" || parts.length !== 2) continue;
        if (["joins", "discover", "create", "feed"].includes(parts[1])) continue;
        if (found.has(parts[1])) continue;
        const name = cleanGroupName(a.getAttribute("aria-label") || a.innerText || a.textContent);
        if (name) found.set(parts[1], { key: parts[1], name, url: `https://www.facebook.com/groups/${parts[1]}/` });
      }

      // Desce na lista (o Facebook vai carregando mais grupos ao fazer scroll).
      const scroller = (() => {
        const all = [document.scrollingElement, ...main.querySelectorAll("*")].filter(Boolean);
        const candidates = all.filter((el) => {
          const pageScroller = el === document.scrollingElement;
          const oy = getComputedStyle(el).overflowY;
          return el.scrollHeight > el.clientHeight + 80 && el.clientHeight > 100 && (pageScroller || oy === "auto" || oy === "scroll");
        });
        candidates.sort((x, y) => y.querySelectorAll('a[href*="/groups/"]').length - x.querySelectorAll('a[href*="/groups/"]').length);
        return candidates[0] || document.scrollingElement;
      })();
      const top = scroller.scrollTop;
      scroller.scrollTop = Math.min(top + Math.max(400, scroller.clientHeight * 0.85), scroller.scrollHeight);
      await sleep(stable ? 1500 : 800); // sem novidades: dá mais tempo ao Facebook para carregar
      const height = scroller.scrollHeight;
      const moved = scroller.scrollTop > top || height > lastHeight;
      lastHeight = height;
      if (found.size === before && !moved) stable++;
      else stable = 0;
      if (stable >= 6) break;
    }
    return { groups: [...found.values()] };
  }

  // ---- Partilhar num grupo ----------------------------------------------------

  const SHARE = /^(share|partilhar|compartilhar)$/i;
  const GROUP_OPTION =
    /^(share to a group|share in a group|share to group|partilhar num grupo|partilhar no grupo|partilhar em grupo|partilhar num grupo de que fazes parte|group|groups|grupo|grupos)$/i;
  // Só o «Publicar» da janela Criar publicação. «Partilhar agora» fica de fora:
  // na janela Partilhar, publica no próprio feed, não no grupo.
  const POST = /^(post|publicar|publicar agora|post now)$/i;

  // No Marketplace o botão chama-se «Partilhar <título do anúncio>».
  const SHARE_LABEL = /^(share|partilhar|compartilhar)\b/i;

  function findShareButton() {
    const scope = document.querySelector('[role="main"]') || document;
    const own = clickables(scope).filter((el) => !el.closest('[role="dialog"]'));
    let c = own.filter((el) => SHARE.test(label(el)));
    if (!c.length) c = own.filter((el) => SHARE_LABEL.test(el.getAttribute("aria-label") || ""));
    if (!c.length) c = clickables(document).filter((el) => !el.closest('[role="dialog"]') && SHARE.test(label(el)));
    return c[0] || null;
  }

  /** «Grupo» / «Partilhar num grupo» dentro da janela Partilhar (nunca o atalho «Grupos» do topo do Facebook). */
  function findGroupOption() {
    return inDialogs((d) => {
      const els = clickables(d).filter(
        (el) => !el.matches("a[href]") && (GROUP_OPTION.test(label(el)) || GROUP_OPTION.test(firstLine(el))),
      );
      // O mais interior: clicar na moldura (role="listitem") não aciona o botão de dentro.
      const inner = els.filter((el) => !els.some((o) => o !== el && el.contains(o)));
      if (inner.length) return inner.sort((a, b) => area(a) - area(b))[0];
      const leaves = [...d.querySelectorAll("span,div")].filter(
        (el) => el.childElementCount === 0 && isVisible(el) && GROUP_OPTION.test(text(el)),
      );
      for (const leaf of leaves) {
        const c = leaf.closest(CLICKABLE);
        if (c && isVisible(c) && d.contains(c) && !c.matches("a[href]")) return c;
      }
      return null;
    });
  }

  /** O campo «Pesquisa grupos» da janela (nunca a pesquisa do Facebook ou do Marketplace). */
  function findSearch() {
    const sel =
      'input[type="search"],input[type="text"],input:not([type]),[role="combobox"],[role="searchbox"],[contenteditable="true"][role="textbox"]';
    return inDialogs((d) => {
      const all = [...d.querySelectorAll(sel)].filter(isVisible);
      const re = /pesquis|procur|search|find|grupo|group/i;
      return (
        all.find((el) => re.test(`${el.getAttribute("placeholder") || ""} ${el.getAttribute("aria-label") || ""}`)) ||
        all.find((el) => el.matches('input[type="search"],[role="searchbox"]')) ||
        null
      );
    });
  }

  /**
   * As pesquisas a tentar na janela «Partilhar num grupo»: o nome como está, sem
   * emojis nem símbolos, as primeiras 4 e 2 palavras, e a palavra mais longa.
   */
  function searchQueries(name) {
    const plain = String(name || "")
      .replace(/[^\p{L}\p{N}\s&'-]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    const words = plain.split(" ").filter((w) => w.length > 1);
    const longest = [...words].sort((a, b) => b.length - a.length)[0] || "";
    const out = [String(name || "").trim(), plain, words.slice(0, 4).join(" "), words.slice(0, 2).join(" "), longest.length >= 5 ? longest : ""];
    return [...new Set(out.filter((q) => q.length >= 3))].slice(0, 5);
  }

  /** Id do grupo no endereço (/groups/<id>/), para escolher o grupo certo entre nomes repetidos. */
  function groupKeyOf(url) {
    try {
      const parts = new URL(url, location.href).pathname.split("/").filter(Boolean);
      return parts[0] === "groups" && parts[1] ? parts[1].toLowerCase() : "";
    } catch {
      return "";
    }
  }

  /** O botão clicável de uma linha da lista (não a foto, que leva à página do grupo). */
  function rowButton(row) {
    const btn = clickables(row).find((el) => !el.matches("a[href]") && el !== row);
    return btn || (row.matches("a[href]") ? null : row);
  }

  /**
   * O grupo nos resultados da pesquisa. Primeiro pelo id do grupo (a foto de
   * cada resultado aponta para /groups/<id>/); senão pelo nome, igual ou a
   * começar igual. Com dois grupos do mesmo nome e sem id, prefere o que
   * coincide até nas maiúsculas; se nem assim se distinguem, não escolhe.
   */
  function findGroupResult(wanted, wantedKey) {
    return inDialogs((d) => {
      const rows = [...d.querySelectorAll('[role="listitem"],[role="option"],[role="row"]')].filter(isVisible);
      if (wantedKey) {
        for (const row of rows) {
          const keys = [...row.querySelectorAll("a[href]")].map((a) => groupKeyOf(a.href));
          if (keys.includes(wantedKey.toLowerCase())) {
            const btn = rowButton(row);
            if (btn) return { el: btn };
          }
        }
      }

      const k = key(wanted);
      if (!k) return null;
      const found = [];
      for (const el of clickables(d)) {
        if (el.matches('a[href],input,[role="combobox"],[role="searchbox"],[role="textbox"]')) continue;
        const lines = text(el).split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 2);
        let score = 0;
        let caseExact = false;
        for (const option of [el.getAttribute("aria-label") || "", ...lines]) {
          const ok = key(option);
          if (!ok) continue;
          // Parcial só quando o Facebook cortou o nome («Carros usados Po…»): nunca
          // um grupo com mais palavras («Carros usados Lisboa» por «Carros usados»).
          const cut = /(…|\.\.\.)\s*$/.test(option.trim());
          const s = ok === k ? 3 : ok.length >= 8 && k.startsWith(ok) && (cut || ok.length >= k.length - 2) ? 2 : 0;
          if (s > score) score = s;
          if (s === 3 && option.replace(/\s+/g, " ").trim() === wanted.replace(/\s+/g, " ").trim()) caseExact = true;
        }
        if (score >= 2) found.push({ el, score, caseExact, row: el.closest('[role="listitem"],[role="option"],[role="row"]') || el });
      }
      if (!found.length) return null;
      const top = Math.max(...found.map((f) => f.score));
      let best = found.filter((f) => f.score === top);
      // Uma linha conta uma vez (o botão e a linha têm o mesmo nome).
      const byRow = new Map();
      for (const f of best) {
        const prev = byRow.get(f.row);
        // O mais pequeno; com o mesmo tamanho, o de dentro (clicar na moldura não aciona o botão).
        const better = !prev || area(f.el) < area(prev.el) || (area(f.el) === area(prev.el) && prev.el.contains(f.el));
        if (better) byRow.set(f.row, { ...f, caseExact: f.caseExact || (prev && prev.caseExact) });
      }
      best = [...byRow.values()];
      if (best.length > 1) {
        const strict = best.filter((f) => f.caseExact);
        if (strict.length === 1) best = strict;
        else return { ambiguous: true };
      }
      return { el: best[0].el };
    });
  }

  /** «Publicar» na janela Criar publicação (seja qual for a ordem das janelas abertas). */
  function findPostButton() {
    return inDialogs((d) => {
      const c = clickables(d).filter((el) => POST.test(label(el)) && isEnabled(el));
      return c[c.length - 1] || null;
    });
  }

  const CONFIRMED = /partilhad[oa] n[oa] grupo|publicad[oa] n[oa] grupo|shared to (the )?group|shared successfully|your post is now (in the group|live)|a tua publica[cç][aã]o (foi partilhada|est[aá] no grupo)|publica[cç][aã]o foi partilhada|your post (was|has been) shared|shared (it )?(to|in) (the )?group|posted (to|in) (the )?group/i;
  const PENDING = /pendente.{0,40}aprova|aguarda.{0,40}aprova|pending.{0,40}approval|awaiting approval|submitted for (admin )?approval|enviad[ao] para aprova|waiting for (admin )?approval|pending admin approval|your post is pending|submitted to (the )?(group )?admins|enviad[ao] aos administradores|aguarda a aprova[cç][aã]o/i;
  const count = (re, s) => (s.match(new RegExp(re.source, "gi")) || []).length;
  // Os avisos curtos do Facebook (o «toast» depois de publicar): aqui pode
  // procurar-se por palavras largas sem apanhar o resto da página.
  const TOAST = /partilhad[oa]|publicad[oa]|shared|posted/i;
  const toastText = () =>
    [...document.querySelectorAll('[role="alert"],[role="status"],[aria-live="polite"],[aria-live="assertive"]')]
      .filter(isVisible)
      .map((el) => text(el).replace(/\.[\w-]+\{[^}]*\}/g, "").trim()) // sem o CSS que o Facebook põe dentro dos avisos
      .filter(Boolean)
      .join(" | ");

  /**
   * Links de publicações em grupos que estão na página (o aviso do Facebook
   * depois de Publicar costuma trazer «Ver publicação»). Normalizados para
   * https://www.facebook.com/groups/<grupo>/posts/<id>/.
   */
  function postUrlOf(href) {
    let u;
    try {
      u = new URL(href, location.href);
    } catch {
      return null;
    }
    if (!/(^|\.)facebook\.com$/.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/groups\/([^/]+)\/(?:posts|permalink)\/(\d+)/);
    if (m) return `https://www.facebook.com/groups/${m[1]}/posts/${m[2]}/`;
    if (u.pathname === "/permalink.php" && u.searchParams.get("story_fbid") && u.searchParams.get("id"))
      return `https://www.facebook.com/permalink.php?story_fbid=${u.searchParams.get("story_fbid")}&id=${u.searchParams.get("id")}`;
    return null;
  }

  function postLinks() {
    const out = [];
    const here = postUrlOf(location.href);
    if (here) out.push(here);
    for (const a of document.querySelectorAll("a[href]")) {
      const l = postUrlOf(a.href);
      if (l) out.push(l);
    }
    return out;
  }

  /**
   * O «Ver publicação» do aviso «Partilhado no teu grupo». O Facebook não lhe
   * põe o link da publicação no href (às vezes é o do anúncio): só ao clicar é
   * que a página passa para /groups/<grupo>/permalink/<id>.
   */
  const VIEW_POST = /^(ver publica[cç][aã]o|view post|ver post)$/i;
  const viewPostControls = () =>
    [...document.querySelectorAll('a, [role="link"], [role="button"], span')].filter(
      (el) => VIEW_POST.test(text(el).trim()) && isVisible(el) && !el.querySelector('a, [role="link"], [role="button"]'),
    );

  // ---- A janela «Partilhar num grupo» ------------------------------------------

  /** Abre Partilhar → Grupo no anúncio aberto e devolve o campo de pesquisa da janela. */
  async function openGroupPicker() {
    // 1. «Partilhar» no anúncio.
    const shareBtn = await waitFor(findShareButton, 30000);
    if (!shareBtn)
      return { fail: { status: "failed", reason: "Não encontrei o botão Partilhar no anúncio. Confirme que o link abre o anúncio.", stop: true } };
    click(shareBtn);

    // 2. «Partilhar num grupo».
    const option = await waitFor(findGroupOption, 20000);
    if (!option) return { fail: { status: "failed", reason: "Depois de Partilhar, não encontrei a opção «Grupo».", stop: true } };
    click(option);
    if (needsCheck()) return { fail: { status: "attention", reason: "O Facebook pediu uma verificação. Nada foi publicado.", stop: true } };

    // 3. A janela com a lista dos grupos (e o campo «Pesquisar grupos»).
    await waitFor(topDialog, 15000);
    let search = await waitFor(findSearch, 15000);
    if (!search) {
      const chooser = inDialogs((d) =>
        clickables(d).find((el) => /selecionar grupo|escolher grupo|select group|choose group/i.test(label(el))),
      );
      if (chooser) {
        click(chooser);
        search = await waitFor(findSearch, 15000);
      }
    }
    if (!search) return { fail: { status: "failed", reason: "Abri a escolha do grupo, mas não encontrei o campo de pesquisa.", stop: true } };
    return { search };
  }

  // «Public group», «Private group», «Grupo público», «Grupo privado»…
  const PRIVACY = /^(public|private|visible|hidden)\s+group\b|^grupo\s+(p[uú]blico|privado|vis[ií]vel|oculto)\b/i;

  /**
   * As linhas da lista de grupos da janela, pela ordem: o nome (1.ª linha), se é
   * público ou privado (2.ª linha) e o elemento a clicar (o mais interior).
   */
  function pickerEntries(d) {
    if (!d) return [];
    const cands = [];
    for (const el of clickables(d)) {
      if (el.matches('input,[role="combobox"],[role="searchbox"],[role="textbox"]')) continue;
      const lines = text(el).split("\n").map((x) => x.trim()).filter(Boolean);
      if (lines.length < 2 || lines.length > 4 || !PRIVACY.test(lines[1])) continue;
      cands.push({ el, name: lines[0], privacy: /private|privado|hidden|oculto/i.test(lines[1]) ? "private" : "public" });
    }
    // Uma linha conta uma vez: fica o elemento mais interior (a moldura não aciona o clique).
    const inner = cands.filter((c) => !cands.some((o) => o !== c && c.el.contains(o.el) && o.name === c.name));
    return inner.map((c) => {
      const a = c.el.querySelector('a[href*="/groups/"]') || c.el.closest('a[href*="/groups/"]');
      const k = a ? groupKeyOf(a.href) : "";
      return { ...c, url: k ? `https://www.facebook.com/groups/${k}/` : null };
    });
  }

  /** Desce na lista da janela até ver `groupName` (nome igual); devolve { el } ou { ambiguous }. */
  async function scrollPickerFor(pickerDialog, groupName, maxRounds = 80) {
    const k = key(groupName);
    if (!k) return null;
    let stable = 0;
    let lastCount = -1;
    for (let round = 0; round < maxRounds; round++) {
      const entries = pickerEntries(pickerDialog());
      const same = entries.filter((e) => key(e.name) === k);
      if (same.length === 1) return { el: same[0].el };
      if (same.length > 1) {
        const exact = same.filter((e) => e.name.replace(/\s+/g, " ").trim() === groupName.replace(/\s+/g, " ").trim());
        return exact.length === 1 ? { el: exact[0].el } : { ambiguous: true };
      }
      const last = entries[entries.length - 1];
      if (!last) return null;
      const scroller = scrollParent(last.el);
      const top = scroller ? scroller.scrollTop : 0;
      last.el.scrollIntoView({ block: "start" });
      if (scroller) scroller.scrollTop = Math.max(scroller.scrollTop, top + 300);
      await sleep(600);
      const moved = scroller && scroller.scrollTop !== top;
      if (!moved && entries.length === lastCount) stable++;
      else stable = 0;
      lastCount = entries.length;
      if (stable >= 3) return null;
    }
    return null;
  }

  /**
   * Lê a lista da janela «Partilhar num grupo» do anúncio aberto, pela ordem em
   * que o Facebook a mostra (só os grupos onde esta conta pode partilhar).
   */
  async function readPicker(max = 500) {
    if (loggedOut()) return { error: "O Facebook pediu para iniciar sessão. Inicie sessão e tente de novo." };
    if (needsCheck()) return { error: "O Facebook pediu uma verificação. Conclua-a na janela do Facebook e tente de novo." };
    const opened = await openGroupPicker();
    if (opened.fail) return { error: opened.fail.reason };
    const search = opened.search;
    const pickerDialog = () => (search.isConnected && search.closest('[role="dialog"]')) || topDialog();
    await waitFor(() => pickerEntries(pickerDialog()).length > 0, 15000);
    const found = new Map();
    let stable = 0;
    for (let round = 0; round < 200 && found.size < max; round++) {
      const entries = pickerEntries(pickerDialog());
      const before = found.size;
      for (const e of entries) {
        const k = key(e.name);
        if (k && !found.has(k)) found.set(k, { name: e.name, privacy: e.privacy, url: e.url });
      }
      const last = entries[entries.length - 1];
      if (!last) break;
      const scroller = scrollParent(last.el);
      const top = scroller ? scroller.scrollTop : 0;
      last.el.scrollIntoView({ block: "start" });
      if (scroller) scroller.scrollTop = Math.max(scroller.scrollTop, top + 300);
      await sleep(stable ? 1200 : 600);
      const moved = scroller && scroller.scrollTop !== top;
      if (found.size === before && !moved) stable++;
      else stable = 0;
      if (stable >= 4) break;
    }
    if (!found.size) return { error: "Abri a janela «Partilhar num grupo», mas não encontrei grupos na lista." };
    return { groups: [...found.values()] };
  }

  async function shareToGroup(groupName, groupUrl) {
    const wantedKey = groupUrl ? groupKeyOf(groupUrl) : "";
    if (loggedOut()) return { status: "attention", reason: "A sessão do Facebook não está iniciada neste Chrome.", stop: true };
    if (postingLimit()) return { status: "rate_limited", reason: `${LIMIT_REASON} Este grupo ainda não foi submetido.`, stop: true };
    if (needsCheck()) return { status: "attention", reason: "O Facebook pediu uma verificação. Conclua-a na janela do Facebook.", stop: true };

    // 1–3. Partilhar → Grupo → a janela «Partilhar num grupo».
    const opened = await openGroupPicker();
    if (opened.fail) return opened.fail;
    const search = opened.search;

    // A lista da janela (só as linhas que são grupos) e o aviso «nenhum grupo».
    const pickerDialog = () => (search.isConnected && search.closest('[role="dialog"]')) || topDialog();
    // Na janela mais recente do Facebook as linhas nem sempre têm o link do grupo:
    // nesse caso contam as linhas com nome (sem o campo de pesquisa).
    const groupRows = () => {
      const d = pickerDialog();
      if (!d) return [];
      const rows = [...d.querySelectorAll('[role="listitem"],[role="option"],[role="row"]')].filter(isVisible);
      const linked = rows.filter((r) => r.querySelector('a[href*="/groups/"]'));
      if (linked.length) return linked;
      const entries = pickerEntries(d).map((e) => e.el);
      if (entries.length) return entries;
      return rows.filter((r) => !r.querySelector("input,[role='combobox'],[role='searchbox']") && firstLine(r).length >= 2);
    };
    const noMatch = () => /nenhum grupo corresponde|no groups match|no groups found|no results|nothing found|sem resultados/i.test(text(pickerDialog() || document.body));
    const snapshot = () => groupRows().map((r) => firstLine(r)).join("|");

    // Espera a lista carregar antes de escrever (escrever cedo demais não filtra nada).
    await waitFor(() => groupRows().length > 0, 15000);
    await sleep(600);

    // A pesquisa do Facebook falha muitas vezes com o nome completo (emojis, «✔️»,
    // «|», «&»…): tenta várias formas, da mais exata para a mais curta.
    const queries = searchQueries(groupName);
    // Primeiro sem escrever nada: a lista da janela, pela ordem, a descer até ao
    // grupo (o nome é o que esta mesma janela mostrou quando a lista foi lida).
    let result = await scrollPickerFor(pickerDialog, groupName);
    let shown = []; // o que a janela mostrou na última pesquisa (para o motivo, se falhar)
    for (const q of result && (result.el || result.ambiguous) ? [] : queries) {
      clearField(search);
      await sleep(250);
      const before = snapshot();
      typeInto(search, q);
      // Espera a lista reagir à pesquisa (mudou, ou «nenhum grupo»).
      await waitFor(() => snapshot() !== before || noMatch(), 8000, 300);
      await sleep(600);
      result = await waitFor(() => findGroupResult(groupName, wantedKey), 6000, 400);
      if (result && result.el) break;
      shown = noMatch() ? [] : groupRows().map((r) => firstLine(r)).filter(Boolean).slice(0, 5);
    }

    // Último recurso, pelo id: lista completa, a descer até o encontrar
    // (o grupo pode ter mudado de nome desde que os grupos foram lidos).
    if (!(result && result.el) && wantedKey) {
      clearField(search);
      await waitFor(() => groupRows().length > 0 && !noMatch(), 8000, 300);
      for (let round = 0; round < 80 && !(result && result.el); round++) {
        result = findGroupResult("", wantedKey);
        if (result && result.el) break;
        const rows = groupRows();
        const last = rows[rows.length - 1];
        if (!last) break;
        const scroller = scrollParent(last);
        const top = scroller ? scroller.scrollTop : 0;
        last.scrollIntoView({ block: "start" });
        if (scroller) scroller.scrollTop = Math.max(scroller.scrollTop, top + 300);
        await sleep(700);
        if (scroller && scroller.scrollTop === top && round > 2) {
          await sleep(1200);
          result = findGroupResult("", wantedKey);
          break;
        }
      }
    }

    if (result && result.ambiguous)
      return {
        status: "failed",
        reason: `Há mais de um grupo chamado «${groupName}» e não consegui distinguir qual é. Não foi submetido; volte a ler os grupos desta conta.`,
        stop: false,
      };
    if (!(result && result.el))
      return {
        status: "failed",
        reason: `Não encontrei o grupo «${groupName}» na escolha do Facebook (pesquisei por ${queries
          .map((q) => `«${q}»`)
          .join(", ")}${wantedKey ? " e pelo id na lista completa" : ""}). ${
          shown.length
            ? `A janela mostrou: ${shown.map((n) => `«${n.slice(0, 60)}»`).join(", ")}.`
            : "A janela não mostrou nenhum grupo: o Facebook não deixa partilhar neste grupo com esta conta (só administradores publicam, não aceita partilhas, ou a adesão ainda está pendente)."
        } Não foi submetido; a fila segue para o próximo.`,
        stop: false,
      };
    click(result.el);

    // 4. «Publicar».
    const post = await waitFor(findPostButton, 20000, 300);
    if (!post)
      return {
        retry: true,
        status: "failed",
        reason: `Escolhi o grupo, mas o botão Publicar não apareceu (janelas abertas: ${
          dialogs().map((d) => `«${firstLine(d).slice(0, 40)}»`).join(", ") || "nenhuma"
        }). Não foi submetido.`,
        stop: false,
      };
    if (postingLimit()) return { status: "rate_limited", reason: `${LIMIT_REASON} Este grupo ainda não foi submetido.`, stop: true };

    const baseline = bodyText();
    const before = { ok: count(CONFIRMED, baseline), pending: count(PENDING, baseline), toast: toastText() };
    const composer = post.closest('[role="dialog"]');
    // Os links de publicações que já lá estavam (o anúncio pode ter alguns): só conta um novo.
    const oldLinks = new Set(postLinks());
    const newLink = () => postLinks().find((l) => !oldLinks.has(l)) || null;
    const oldViews = new Set(viewPostControls());
    const newView = () => viewPostControls().find((el) => !oldViews.has(el)) || null;
    // Carrega no «Ver publicação» do aviso e espera que a página mostre a publicação.
    const openView = async (el) => {
      click(el);
      for (let i = 0; i < 20; i++) {
        await sleep(400);
        const link = newLink();
        if (link) return link;
      }
      return null;
    };
    // Depois de confirmado, uns segundos para o aviso com «Ver publicação» aparecer.
    const withLink = async (r) => {
      let link = newLink();
      for (let i = 0; !link && i < 8; i++) {
        const view = newView();
        if (view) {
          link = await openView(view);
          break;
        }
        await sleep(500);
        link = newLink();
      }
      return link ? { ...r, postUrl: link } : r;
    };
    click(post);

    // 5. O que o Facebook respondeu (até 45 s). Sinais, por ordem: limite ou
    // verificação; aviso de pendente/partilhado; erro numa janela; e, por fim,
    // a janela Criar publicação fechar sem erro (o Facebook só a fecha quando
    // aceita a publicação) — aí espera-se ainda uns segundos por um aviso de
    // «pendente» antes de dar como publicado.
    const ERROR = /n[aã]o foi poss[ií]vel (publicar|partilhar)|n[aã]o (conseguimos|consegui) (publicar|partilhar)|couldn.?t (post|share)|unable to (post|share)|something went wrong|algo correu mal|ocorreu um erro/i;
    let closedAt = 0;
    const end = Date.now() + 45000;
    while (Date.now() < end) {
      const failure = dialogs().find((d) => d !== composer && ERROR.test(text(d)));
      if (failure)
        return {
          status: "failed",
          reason: `O Facebook mostrou um erro depois de Publicar: «${text(failure).replace(/\s+/g, " ").slice(0, 160)}». Verifique este grupo.`,
          stop: true,
        };
      // Fechada a sério: nem o mesmo elemento nem outra janela «Criar publicação» com conteúdo.
      const composerOpen = (composer && isVisible(composer)) || dialogs().some((d) => /^(criar publica|create post)/i.test(firstLine(d)) && clickables(d).length > 3);
      if (composer && !closedAt && !composerOpen) closedAt = Date.now();
      if (closedAt && composerOpen) closedAt = 0;
      // Apareceu o link da publicação nova: está publicada.
      const link = newLink();
      if (link) return { status: "confirmed", reason: "Publicado (o Facebook mostrou o link da publicação).", stop: false, postUrl: link };
      // O aviso «Partilhado no teu grupo · Ver publicação»: está publicada; abre-a para guardar o link.
      const view = newView();
      if (view) {
        const viewed = await openView(view);
        return {
          status: "confirmed",
          reason: viewed ? "Publicado (abri «Ver publicação» e guardei o link)." : "Publicado (o Facebook mostrou «Ver publicação»).",
          stop: false,
          ...(viewed ? { postUrl: viewed } : {}),
        };
      }
      if (closedAt && Date.now() - closedAt > 6000)
        return withLink({
          status: "confirmed",
          reason: "O Facebook aceitou a publicação (a janela fechou sem erro). Se o grupo exigir aprovação, fica pendente lá.",
          stop: false,
        });
      await sleep(700); // o aviso do Facebook («enviado para aprovação») só fica uns 4 s
      if (postingLimit())
        return {
          status: "rate_limited",
          reason: "O Facebook mostrou o limite de publicações depois de carregar em Publicar. O resultado deste grupo é incerto; verifique-o antes de tentar de novo. A fila parou.",
          stop: true,
        };
      if (needsCheck()) return { status: "uncertain", reason: "O Facebook pediu uma verificação depois de Publicar. Verifique este grupo.", stop: true };
      const now = bodyText();
      if (count(PENDING, now) > before.pending)
        return { status: "pending", reason: "Submetido para aprovação dos administradores do grupo.", stop: false };
      if (count(CONFIRMED, now) > before.ok) return withLink({ status: "confirmed", reason: "Confirmação vista no Facebook.", stop: false });
      const toast = toastText();
      if (toast !== before.toast && TOAST.test(toast) && !PENDING.test(toast))
        return withLink({ status: "confirmed", reason: `Confirmação vista no Facebook: «${toast.slice(0, 120)}»`, stop: false });
    }
    // Sem aviso nenhum. Fica «Por confirmar» (não volta a ser tentado sozinho);
    // a página Partilhas decide se a fila segue (só pára se se repetir).
    return {
      status: "uncertain",
      reason: "Carreguei em Publicar, mas não vi a confirmação do Facebook. Verifique este grupo antes de voltar a tentar.",
      stop: true,
    };
  }

  // ---- Procurar grupos novos e aderir -----------------------------------------
  //
  // Na página de pesquisa de grupos (/search/groups/?q=…) cada resultado é um
  // [role=article] no [role=feed]: nome, «Público · 12K membros · …» e um
  // botão «Aderir» (aria-label «Join group <nome>»). Depois de aderir, o botão
  // passa a «Visitar» (grupo público) ou «Pendente» (grupo privado).

  const JOIN_BTN = /^(join|aderir|participar|entrar)( (group|ao grupo|no grupo|grupo)\b.*)?$/i;
  const MEMBER_BTN = /^(visit|visitar|view group|ver grupo|visit group|visitar grupo)$/i;
  const PENDING_BTN = /^(pending|pendente|cancel request|cancelar pedido|requested|pedido enviado)$/i;
  const JOIN_LIMIT =
    /(can'?t|cannot|can’t) join (more|any more|any) groups|joined too many groups|temporarily (blocked|restricted) from joining|you can'?t use this feature right now|n[aã]o podes aderir a (mais )?grupos|aderiste a demasiados grupos|n[aã]o podes usar esta funcionalidade|you('|’)re temporarily blocked|est[aá]s temporariamente bloquead/i;
  const QUESTIONS = /question|pergunta|answer|respond|regras do grupo|group rules|participation questions|membership questions/i;
  const NO_RESULTS = /no results|we didn'?t find any results|sem resultados|n[aã]o encontr[aá]mos resultados|nenhum resultado/i;

  const articles = () => [...document.querySelectorAll('[role="feed"] [role="article"]')];

  function groupKeyOfArticle(art) {
    for (const a of art.querySelectorAll('a[href*="/groups/"]')) {
      const k = groupKeyOf(a.href);
      if (k) return k;
    }
    return "";
  }

  function articleButton(art) {
    const btns = [...art.querySelectorAll('[role="button"],button')].filter(isVisible);
    for (const b of btns) {
      const aria = (b.getAttribute("aria-label") || "").trim();
      const t = firstLine(b);
      if (/^(join group|aderir ao grupo|participar no grupo|entrar no grupo)\b/i.test(aria) || JOIN_BTN.test(t)) return { el: b, state: "join" };
      if (MEMBER_BTN.test(t) || /^(visit|visitar)\b/i.test(aria)) return { el: b, state: "member" };
      if (PENDING_BTN.test(t) || /^(cancel request|cancelar pedido)\b/i.test(aria)) return { el: b, state: "pending" };
    }
    return { el: null, state: "other" };
  }

  function readArticle(art) {
    const k = groupKeyOfArticle(art);
    if (!k) return null;
    const lines = text(art).split("\n").map((s) => s.trim()).filter(Boolean);
    const name = cleanGroupName(lines[0]);
    if (!name) return null;
    const meta = lines[1] || "";
    const privacy = /^(public|p[uú]blico)/i.test(meta) ? "public" : /^(private|privado)/i.test(meta) ? "private" : null;
    const info = meta.replace(/^(public|p[uú]blico|private|privado)\s*·\s*/i, "");
    return { key: k, name, url: `https://www.facebook.com/groups/${k}/`, privacy, info, state: articleButton(art).state };
  }

  /** Lê os resultados da pesquisa de grupos, descendo até `max` resultados ou ao fim. */
  async function scanSearch(max) {
    if (loggedOut()) return { error: "O Facebook pediu para iniciar sessão. Inicie sessão e tente de novo." };
    if (needsCheck()) return { error: "O Facebook pediu uma verificação. Conclua-a na janela do Facebook e tente de novo." };
    const ready = await waitFor(() => articles().length || NO_RESULTS.test(bodyText()), 20000);
    if (!ready || !articles().length) return { groups: [] };
    const limit = Math.max(1, Math.min(200, Number(max) || 30));
    const found = new Map();
    let stable = 0;
    for (let round = 0; round < 40 && found.size < limit; round++) {
      const before = found.size;
      for (const art of articles()) {
        const g = readArticle(art);
        if (g && !found.has(g.key)) found.set(g.key, g);
      }
      const last = articles().pop();
      if (last) last.scrollIntoView({ block: "end" });
      await sleep(stable ? 2000 : 1200);
      if (found.size === before) stable++;
      else stable = 0;
      if (stable >= 4) break;
    }
    return { groups: [...found.values()].slice(0, limit) };
  }

  function closeDialog(d) {
    const btn = [...d.querySelectorAll('[role="button"],button')].find((b) =>
      /^(close|fechar|cancel|cancelar|not now|agora n[aã]o)$/i.test((b.getAttribute("aria-label") || firstLine(b)).trim()),
    );
    if (btn) click(btn);
    else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  }

  /** Carrega em «Aderir» no resultado do grupo `wantedKey` e diz o que aconteceu. */
  async function joinFromSearch(wantedKey) {
    const wanted = String(wantedKey || "").toLowerCase();
    if (loggedOut()) return { status: "limited", reason: "O Facebook pediu para iniciar sessão.", stop: true };
    if (needsCheck()) return { status: "limited", reason: "O Facebook pediu uma verificação. Conclua-a e tente mais tarde.", stop: true };
    await waitFor(() => articles().length || NO_RESULTS.test(bodyText()), 20000);
    let art = null;
    for (let round = 0; round < 15 && !art; round++) {
      art = articles().find((a) => groupKeyOfArticle(a) === wanted) || null;
      if (art) break;
      const last = articles().pop();
      if (!last) break;
      last.scrollIntoView({ block: "end" });
      await sleep(1500);
    }
    if (!art) return { status: "failed", reason: "O grupo já não aparece na pesquisa do Facebook.", stop: false };

    const btn = articleButton(art);
    if (btn.state === "member") return { status: "member", reason: "Já era membro deste grupo.", stop: false };
    if (btn.state === "pending") return { status: "member", reason: "O pedido de adesão já estava feito.", stop: false };
    if (!btn.el) return { status: "failed", reason: "Não encontrei o botão Aderir neste grupo.", stop: false };

    return joinArticle(art, btn.el);
  }

  /** Carrega no «Aderir» de um resultado e espera pelo que o Facebook responde. */
  async function joinArticle(art, joinBtn) {
    const oldDialogs = new Set(dialogs());
    const limitBefore = count(JOIN_LIMIT, bodyText());
    click(joinBtn);

    let questionsDialog = null;
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      await sleep(600);
      if (count(JOIN_LIMIT, bodyText()) > limitBefore)
        return {
          status: "limited",
          reason: "O Facebook não deixou aderir a mais grupos por agora. Pare as adesões nesta conta durante uns dias.",
          stop: true,
        };
      if (needsCheck()) return { status: "limited", reason: "O Facebook pediu uma verificação depois de Aderir. Pare e verifique a conta.", stop: true };
      const state = articleButton(art).state;
      if (state === "member") return { status: "joined", reason: "Entrou no grupo.", stop: false };
      if (state === "pending") return { status: "requested", reason: "Pedido enviado: fica à espera dos administradores do grupo.", stop: false };
      const fresh = dialogs().find((d) => !oldDialogs.has(d));
      if (fresh) {
        const hasInputs = fresh.querySelector('textarea,input[type="text"],[contenteditable="true"],[role="radio"],[role="checkbox"]');
        if (hasInputs || QUESTIONS.test(text(fresh))) {
          questionsDialog = fresh;
          break;
        }
      }
    }

    if (questionsDialog) {
      // As respostas são do utilizador: não se preenchem nem se aceitam regras por ele.
      closeDialog(questionsDialog);
      await sleep(1500);
      if (articleButton(art).state === "pending")
        return {
          status: "requested",
          reason: "Pedido enviado, mas o grupo tem perguntas sem resposta: responda no Facebook para ser aceite.",
          stop: false,
        };
      return { status: "questions", reason: "O grupo pede respostas antes de aceitar: abra o grupo no Facebook e responda.", stop: false };
    }
    return { status: "failed", reason: "Carreguei em Aderir, mas não vi o resultado. Veja o grupo no Facebook.", stop: false };
  }

  /**
   * Na página de pesquisa de grupos: carrega em «Aderir», um a um e pela ordem
   * da página, nos primeiros `max` grupos que ainda dão para aderir. Salta os
   * que a conta já conhece (`skipKeys` = ids dos grupos, `skipNames` = nomes).
   */
  async function joinFirst(max, skipKeys, skipNames) {
    if (loggedOut()) return { error: "O Facebook pediu para iniciar sessão. Inicie sessão e tente de novo." };
    if (needsCheck()) return { error: "O Facebook pediu uma verificação. Conclua-a na janela do Facebook e tente de novo." };
    const limit = Math.max(1, Math.min(50, Number(max) || 5));
    const nameKey = (n) => norm(String(n || "")).replace(/[^a-z0-9]+/g, " ").trim();
    const keys = new Set((Array.isArray(skipKeys) ? skipKeys : []).map((k) => String(k).toLowerCase()));
    const names = new Set((Array.isArray(skipNames) ? skipNames : []).map(nameKey).filter(Boolean));
    await waitFor(() => articles().length || NO_RESULTS.test(bodyText()), 20000);
    const seen = new Set();
    const results = [];
    let idle = 0;
    for (let round = 0; round < 60 && results.length < limit && idle < 4; round++) {
      let progressed = false;
      for (const art of articles()) {
        if (results.length >= limit) break;
        if (seen.has(art)) continue;
        seen.add(art);
        progressed = true;
        const g = readArticle(art);
        if (!g || g.state !== "join" || keys.has(g.key) || names.has(nameKey(g.name))) continue;
        const btn = articleButton(art);
        if (!btn.el) continue;
        if (results.length) await sleep(3000 + Math.random() * 3000); // um pequeno intervalo entre grupos
        const r = await joinArticle(art, btn.el);
        results.push({ key: g.key, name: g.name, url: g.url, status: r.status, reason: r.reason });
        if (r.stop) return { results, stop: true, reason: r.reason };
      }
      if (results.length >= limit) break;
      idle = progressed ? 0 : idle + 1;
      const last = articles().pop();
      if (!last) break;
      last.scrollIntoView({ block: "end" });
      await sleep(1500);
    }
    return { results, stop: false };
  }

  window.__cmPartilhas = { scanGroups, shareToGroup, readPicker, scanSearch, joinFromSearch, joinFirst, searchQueries };
})();
