// Ponte entre o separador Partilhas → Fast do backoffice e a extensão Fast.
//
// Usa nomes de mensagens próprios («coremotors-fast-…»): pode estar instalada
// ao lado da extensão «CoreMotors Partilhas» sem que uma responda pela outra.
// Não decide nada: o service worker é que vê se o site está autorizado.
(() => {
  const PAGE = "coremotors-fast-page";
  const EXT = "coremotors-fast-ext";
  const TYPES = new Set(["hello", "readGroups", "readPicker", "share", "searchGroups", "joinGroup", "joinFirst", "setSchedules", "saveLogin", "forgetLogin", "switchAccount"]);

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.source !== PAGE || typeof data.id !== "string" || !TYPES.has(data.type)) return;
    const reply = (body) => window.postMessage({ source: EXT, id: data.id, ...body }, location.origin);
    try {
      chrome.runtime.sendMessage({ type: data.type, payload: data.payload }, (response) => {
        if (chrome.runtime.lastError) {
          reply({ ok: false, error: "A extensão Fast foi atualizada ou desligada. Recarregue esta página." });
          return;
        }
        reply(response || { ok: false, error: "A extensão Fast não respondeu." });
      });
    } catch {
      reply({ ok: false, error: "A extensão Fast foi atualizada ou desligada. Recarregue esta página." });
    }
  });
})();
