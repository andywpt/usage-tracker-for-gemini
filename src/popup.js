// popup.js — Controls the compact settings popup.

(() => {
  "use strict";

  const btnRefresh = document.getElementById("refreshBtn");
  const optSidebar = document.getElementById("optSidebar");
  const optComposer = document.getElementById("optComposer");
  const optPoll = document.getElementById("optPoll");

  let state = null;

  function send(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) return resolve(null);
        resolve(res || null);
      });
    });
  }

  function render() {
    if (!state) return;
    const cfg = state.settings || {};
    optSidebar.checked = cfg.showSidebar !== false;
    optComposer.checked = Boolean(cfg.showComposerBar);
    optPoll.value = String(cfg.pollMinutes || 1);
  }

  async function loadState() {
    const res = await send({ type: "GET_STATE" });
    if (res && res.ok) {
      state = res;
      render();
    }
  }

  btnRefresh.addEventListener("click", async () => {
    btnRefresh.classList.add("spin");
    await send({
      type: "REQUEST_TAB_REFRESH",
      authIndex: state && state.activeAuthIndex != null ? Number(state.activeAuthIndex) : null,
      tabId: state && state.isGeminiTab ? state.activeTabId : null
    });
    setTimeout(() => {
      btnRefresh.classList.remove("spin");
    }, 900);
  });

  function bindSetting(el, key, parse) {
    el.addEventListener("change", async () => {
      const val = parse ? parse(el) : el.value;
      const res = await send({ type: "UPDATE_SETTINGS", patch: { [key]: val } });
      if (res && res.ok && state) {
        state.settings = res.settings;
      }
    });
  }

  bindSetting(optSidebar, "showSidebar", (el) => el.checked);
  bindSetting(optComposer, "showComposerBar", (el) => el.checked);
  bindSetting(optPoll, "pollMinutes", (el) => Number(el.value));

  chrome.storage.onChanged.addListener(() => {
    loadState();
  });

  loadState();
})();
