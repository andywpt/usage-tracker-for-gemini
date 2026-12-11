// content.js — Mounts the Claude-Usage-Tracker-style Sidebar Panel & Composer Bar on gemini.google.com.

(() => {
  "use strict";
  if (window.__gutContentLoaded) return;
  window.__gutContentLoaded = true;

  const Parser = window.GeminiQuotaParser;
  const SRC_IN = "gut-injector";
  const SRC_OUT = "gut-content";

  const SIDEBAR_ID = "gut-sidebar-panel";
  const COMPOSER_ID = "gut-composer-bar";

  let currentUsage = null;
  let currentSettings = {
    showSidebar: true,
    showComposerBar: false,
    pollMinutes: 1
  };
  let isRefreshing = false;
  let settingsOpen = false;
  let reqCounter = 0;
  let refreshAfterGenTimer = null;
  let mountDebounceTimer = null;
  let sidebarResizeObserver = null;
  let observedSidebar = null;

  function getAuthIndex() {
    return Parser.authIndexFromUrl(location.pathname);
  }

  function detectTheme() {
    const bg = getComputedStyle(document.body).backgroundColor || "";
    const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (m) {
      const r = Number(m[1]);
      const g = Number(m[2]);
      const b = Number(m[3]);
      // Perceived luminance threshold
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      return lum < 128 ? "dark" : "light";
    }
    if (document.body.classList.contains("dark-theme") || document.documentElement.classList.contains("dark")) {
      return "dark";
    }
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function detectAccountMeta() {
    let accountLabel = "";
    let tierLabel = "";
    try {
      // Look for tier badges like Ultra / Pro near sidebar footer or avatar area
      const tierEl = document.querySelector(
        '[data-test-id="tier-badge"], .mavatar-tier-label, [class*="tier" i]'
      );
      if (tierEl && tierEl.textContent) {
        const t = tierEl.textContent.trim();
        if (/^(ultra|pro|advanced|plus)$/i.test(t)) tierLabel = t;
      }
      // Check Google account button aria-label (e.g., "Google 帳戶：王麗華 (amylife8888@gmail.com)")
      const acctBtn = document.querySelector(
        'a[aria-label*="@"], button[aria-label*="@"], [aria-label*="Google"]'
      );
      if (acctBtn) {
        const aria = acctBtn.getAttribute("aria-label") || "";
        const emailMatch = aria.match(/[\w.+-]+@[\w.-]+/);
        if (emailMatch) accountLabel = emailMatch[0];
      }
    } catch (_) {}
    return { accountLabel, tierLabel };
  }

  function requestQuotaFetch() {
    isRefreshing = true;
    renderAll();
    const requestId = ++reqCounter;
    window.postMessage(
      { source: SRC_OUT, type: "FETCH_QUOTA", requestId },
      location.origin
    );
    // Failsafe clear spinner if page-injector doesn't respond in 12s
    setTimeout(() => {
      if (isRefreshing) {
        isRefreshing = false;
        renderAll();
      }
    }, 12000);
  }

  function sendRuntime(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(res || null);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  // ---- DOM Anchor Discovery ------------------------------------------------

  function findSidebarTextNode(root, labelSet) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const txt = (node.nodeValue || "").trim();
      if (!labelSet.has(txt)) continue;
      const el = node.parentElement;
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.left >= 0 && r.left < 280 && r.top > 40) {
        return el;
      }
    }
    return null;
  }

  function findSidebarContainer() {
    // Strategy 1: Walk up from a visible left-sidebar text label ("筆記本" / "新對話" / "全部" / "Recent")
    const anchorLabels = new Set([
      "筆記本",
      "Notebooks",
      "全部",
      "Recent",
      "近期",
      "新對話",
      "New chat",
      "媒體庫"
    ]);
    const marker = findSidebarTextNode(document.body, anchorLabels);
    if (marker) {
      let best = null;
      for (let p = marker.parentElement; p && p !== document.body; p = p.parentElement) {
        const r = p.getBoundingClientRect();
        if (r.left <= 24 && r.width >= 170 && r.width <= 380 && r.height >= window.innerHeight * 0.5) {
          best = p;
        }
      }
      if (best) return best;
    }

    // Strategy 2: Known Angular/Material sidebar elements (only if visible & wide enough)
    const candidates = document.querySelectorAll(
      "bard-sidenav, side-navigation-v2, mat-sidenav, nav, aside"
    );
    for (const el of candidates) {
      const rect = el.getBoundingClientRect();
      if (rect.left <= 40 && rect.height >= 260 && rect.width >= 170 && rect.width <= 420) {
        return el;
      }
    }
    return null;
  }

  function isVerticalStack(el) {
    const cs = getComputedStyle(el);
    if (cs.display.includes("flex")) {
      return cs.flexDirection === "column" || cs.flexDirection === "column-reverse";
    }
    return cs.display === "block" || cs.display === "grid" || cs.display === "flow-root";
  }

  function findSidebarInsertAnchor(sidebar) {
    // Priority 1: Right above "筆記本" / "Notebooks" (sits cleanly under "顯示更多", always above fold)
    // Priority 2: Right above "全部" / "Recent" / "近期" (chat list)
    const labelGroups = [
      new Set(["筆記本", "Notebooks"]),
      new Set(["全部", "Recent", "近期", "最近"])
    ];
    for (const labels of labelGroups) {
      const marker = findSidebarTextNode(sidebar, labels);
      if (!marker) continue;
      // Walk up to the section wrapper that is a direct child of a vertical stack with multiple sections
      let target = marker;
      while (target.parentElement && target.parentElement !== sidebar) {
        const parent = target.parentElement;
        const pRect = parent.getBoundingClientRect();
        if (
          isVerticalStack(parent) &&
          parent.children.length >= 2 &&
          pRect.width >= 160 &&
          pRect.height >= 150
        ) {
          return { parent, before: target };
        }
        target = parent;
      }
      if (target.parentElement) {
        return { parent: target.parentElement, before: target };
      }
    }

    const historySelectors = [
      "conversations-list",
      '[data-test-id="conversations-list"]',
      ".conversations-container",
      ".chat-history",
      '[data-test-id="all-conversations"]'
    ];
    for (const sel of historySelectors) {
      const target = sidebar.querySelector(sel);
      if (target && target.parentElement) {
        return { parent: target.parentElement, before: target };
      }
    }

    const scrollables = sidebar.querySelectorAll(
      ".overflow-container, .side-nav-scrollable-content, [class*='scroll' i]"
    );
    for (const sc of scrollables) {
      if (sc.clientHeight > 120 && sc.children.length > 0) {
        return { parent: sc, before: sc.firstElementChild };
      }
    }

    return { parent: sidebar, before: sidebar.firstElementChild || null };
  }

  function findComposerAnchor() {
    const inputArea = document.querySelector("input-area-v2");
    if (inputArea) {
      // Place directly inside input-area-v2 at the bottom, or right after it
      return { parent: inputArea.parentElement || inputArea, after: inputArea };
    }
    const editor = document.querySelector(
      'rich-textarea [contenteditable="true"], [contenteditable="true"][role="textbox"]'
    );
    if (editor) {
      const box =
        editor.closest("fieldset") ||
        editor.closest(".input-area-container") ||
        editor.closest(".input-area") ||
        editor.closest("form") ||
        editor.parentElement;
      if (box && box.parentElement) {
        return { parent: box.parentElement, after: box };
      }
    }
    return null;
  }

  function updateSidebarVisibility(sidebar, panel) {
    if (!panel) return;
    if (!currentSettings.showSidebar) {
      panel.style.display = "none";
      return;
    }
    if (!sidebar) {
      panel.style.display = "none";
      return;
    }
    const width = sidebar.getBoundingClientRect().width;
    panel.style.display = width < 155 ? "none" : "";
  }

  function ensureMounted() {
    const theme = detectTheme();

    let didCreateSide = false;
    // 1. Sidebar panel
    const sidebar = findSidebarContainer();
    let sidePanel = document.getElementById(SIDEBAR_ID);
    if (sidebar) {
      const anchor = findSidebarInsertAnchor(sidebar);
      const alreadyAtAnchor =
        sidePanel &&
        sidePanel.parentElement === anchor.parent &&
        (anchor.before ? sidePanel.nextElementSibling === anchor.before : sidePanel === anchor.parent.lastElementChild) &&
        (!currentSettings.showSidebar || sidePanel.getBoundingClientRect().height > 0);

      if (!alreadyAtAnchor) {
        if (!sidePanel) {
          sidePanel = document.createElement("div");
          sidePanel.id = SIDEBAR_ID;
          sidePanel.className = `gut-root gut-sidebar gut-${theme}`;
          didCreateSide = true;
        }
        if (anchor.before && anchor.before.parentElement === anchor.parent) {
          anchor.parent.insertBefore(sidePanel, anchor.before);
        } else {
          anchor.parent.appendChild(sidePanel);
        }
      }
      sidePanel.classList.toggle("gut-dark", theme === "dark");
      sidePanel.classList.toggle("gut-light", theme === "light");
      updateSidebarVisibility(sidebar, sidePanel);

      if (observedSidebar !== sidebar) {
        if (sidebarResizeObserver) sidebarResizeObserver.disconnect();
        observedSidebar = sidebar;
        if (typeof ResizeObserver !== "undefined") {
          sidebarResizeObserver = new ResizeObserver(() => {
            const p = document.getElementById(SIDEBAR_ID);
            updateSidebarVisibility(sidebar, p);
          });
          sidebarResizeObserver.observe(sidebar);
        }
      }
    }

    let didCreateComp = false;
    // 2. Composer bar
    const composerAnchor = findComposerAnchor();
    let compBar = document.getElementById(COMPOSER_ID);
    if (composerAnchor) {
      if (!compBar || !document.body.contains(compBar)) {
        if (compBar) compBar.remove();
        compBar = document.createElement("div");
        compBar.id = COMPOSER_ID;
        compBar.className = `gut-root gut-composer gut-${theme}`;
        didCreateComp = true;
        if (composerAnchor.after && composerAnchor.after.parentElement === composerAnchor.parent) {
          composerAnchor.after.insertAdjacentElement("afterend", compBar);
        } else {
          composerAnchor.parent.appendChild(compBar);
        }
      }
      compBar.classList.toggle("gut-dark", theme === "dark");
      compBar.classList.toggle("gut-light", theme === "light");
      compBar.style.display = currentSettings.showComposerBar ? "" : "none";
    }

    return { didCreateSide, didCreateComp };
  }

  // ---- Rendering -----------------------------------------------------------

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderWindowRow(label, win, now) {
    const pct = win ? Math.round(win.pct) : null;
    const sev = pct === null ? "muted" : Parser.getSeverity(pct);
    const countdown = win && win.resetsAt ? Parser.formatCountdown(win.resetsAt, now) : "—";
    const exactReset = win && win.resetsAt ? `重設時間：${Parser.formatResetTime(win.resetsAt)}` : "";
    const ptsNote =
      win && win.limit
        ? `\n剩餘點數：${Number(win.remaining).toLocaleString()} / ${Number(win.limit).toLocaleString()}`
        : "";
    const tipText = `${exactReset}${ptsNote}`.trim();
    const widthPct = pct === null ? 0 : Math.min(100, Math.max(0, pct));

    return `
      <div class="gut-row" title="${escapeHtml(tipText)}">
        <div class="gut-row-meta">
          <span class="gut-row-label">${escapeHtml(label)}：</span>
          <span class="gut-row-pct gut-sev-${sev}">${pct === null ? "—" : `${pct}%`}</span>
          <span class="gut-row-timer" title="${escapeHtml(tipText)}">
            <svg class="gut-clock-ico" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.3"/>
              <path d="M8 4.4v3.8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
            </svg>
            ${escapeHtml(countdown)}
          </span>
        </div>
        <div class="gut-track">
          <div class="gut-fill gut-sev-${sev}" style="width:${widthPct}%"></div>
        </div>
      </div>
    `;
  }

  function renderSidebar() {
    const panel = document.getElementById(SIDEBAR_ID);
    if (!panel || !currentSettings.showSidebar) return;

    const now = Date.now();
    const authIdx = getAuthIndex();
    const usage = currentUsage;

    let bodyHtml = "";
    if (!usage && isRefreshing) {
      bodyHtml = `<div class="gut-status">讀取用量中…</div>`;
    } else if (usage && usage.compute) {
      const rows = [];
      if (usage.compute.short) {
        rows.push(renderWindowRow("5 小時", usage.compute.short, now));
      }
      if (usage.compute.weekly) {
        rows.push(renderWindowRow("每週", usage.compute.weekly, now));
      }
      bodyHtml = rows.join("");
    } else if (usage && usage.kind === "counters") {
      const top = Parser.getPrimaryWindow(usage, "max");
      bodyHtml = renderWindowRow("配額", top, now);
    } else if (usage && usage.error) {
      const errText =
        usage.error === "signed_out"
          ? "尚未登入或工作階段過期"
          : `讀取失敗 (${usage.error})`;
      bodyHtml = `<div class="gut-status gut-err">${escapeHtml(errText)}</div>`;
    } else if (usage && usage.kind === "none") {
      bodyHtml = `<div class="gut-status">此帳號暫無用量上限資料</div>`;
    } else {
      bodyHtml = `<div class="gut-status">點擊 ↻ 讀取用量</div>`;
    }

    const settingsHtml = settingsOpen
      ? `
      <div class="gut-inline-settings">
        <label class="gut-toggle">
          <input type="checkbox" data-gut-setting="showComposerBar" ${
            currentSettings.showComposerBar ? "checked" : ""
          } />
          <span>輸入框進度條</span>
        </label>
        <div class="gut-inline-row">
          <span>更新頻率</span>
          <select data-gut-setting="pollMinutes">
            <option value="1" ${currentSettings.pollMinutes === 1 ? "selected" : ""}>1 分</option>
            <option value="2" ${currentSettings.pollMinutes === 2 ? "selected" : ""}>2 分</option>
            <option value="5" ${currentSettings.pollMinutes === 5 ? "selected" : ""}>5 分</option>
          </select>
        </div>
      </div>
    `
      : "";

    panel.innerHTML = `
      <div class="gut-header">
        <div class="gut-title-wrap">
          <span class="gut-title">用量</span>
        </div>
        <div class="gut-actions">
          <button type="button" class="gut-icon-btn ${isRefreshing ? "gut-spin" : ""}" data-gut-action="refresh" title="立即重新整理用量" aria-label="重新整理用量">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.65M13.5 2.5v2.8h-2.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          <button type="button" class="gut-icon-btn ${settingsOpen ? "gut-active" : ""}" data-gut-action="settings" title="顯示設定" aria-label="顯示設定">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
              <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.9"/>
            </svg>
          </button>
        </div>
      </div>
      <div class="gut-rows">${bodyHtml}</div>
      ${settingsHtml}
    `;

    panel.querySelector('[data-gut-action="refresh"]')?.addEventListener("click", (e) => {
      e.stopPropagation();
      requestQuotaFetch();
    });
    panel.querySelector('[data-gut-action="settings"]')?.addEventListener("click", (e) => {
      e.stopPropagation();
      settingsOpen = !settingsOpen;
      renderSidebar();
    });
    panel.querySelector('[data-gut-setting="showComposerBar"]')?.addEventListener("change", (e) => {
      const checked = Boolean(e.target.checked);
      currentSettings.showComposerBar = checked;
      sendRuntime({ type: "UPDATE_SETTINGS", patch: { showComposerBar: checked } });
      ensureMounted();
      renderComposerBar();
    });
    panel.querySelector('[data-gut-setting="pollMinutes"]')?.addEventListener("change", (e) => {
      const val = Number(e.target.value) || 1;
      currentSettings.pollMinutes = val;
      sendRuntime({ type: "UPDATE_SETTINGS", patch: { pollMinutes: val } });
    });
  }

  function renderComposerBar() {
    const bar = document.getElementById(COMPOSER_ID);
    if (!bar) return;
    if (!currentSettings.showComposerBar) {
      bar.style.display = "none";
      return;
    }
    bar.style.display = "";

    const now = Date.now();
    const usage = currentUsage;
    const primary = Parser.getPrimaryWindow(usage, "max");

    if (!primary) {
      bar.innerHTML = `
        <div class="gut-comp-inner" data-gut-action="refresh" title="點擊重新整理 Gemini 用量">
          <span class="gut-comp-muted">${
            isRefreshing
              ? "正在讀取 Gemini 用量…"
              : usage && usage.error
              ? `用量讀取失敗 (${escapeHtml(usage.error)}) · 點此重試`
              : "Gemini 用量：尚無資料 · 點此讀取"
          }</span>
        </div>
      `;
      bar.querySelector('[data-gut-action="refresh"]')?.addEventListener("click", requestQuotaFetch);
      return;
    }

    const pct = Math.round(primary.pct);
    const sev = Parser.getSeverity(pct);
    const countdown = Parser.formatCountdown(primary.resetsAt, now);

    // Secondary summary for tooltip (and optional compact pill)
    const tipLines = [];
    let secondaryHtml = "";
    if (usage && usage.compute) {
      const s = usage.compute.short;
      const w = usage.compute.weekly;
      if (s) {
        tipLines.push(`5 小時：${Math.round(s.pct)}%（重設 ${Parser.formatResetTime(s.resetsAt)}）`);
      }
      if (w) {
        tipLines.push(`每週：${Math.round(w.pct)}%（重設 ${Parser.formatResetTime(w.resetsAt)}）`);
      }
      const other = primary.key === "weekly" ? s && { label: "5 小時", ...s } : w && { label: "每週", ...w };
      if (other) {
        secondaryHtml = `<span class="gut-comp-sep">·</span><span class="gut-comp-secondary">${escapeHtml(
          other.label
        )} ${Math.round(other.pct)}%</span>`;
      }
    }
    tipLines.push("點擊立即重新整理");

    bar.innerHTML = `
      <div class="gut-comp-inner" data-gut-action="refresh" title="${escapeHtml(tipLines.join("\n"))}">
        <span class="gut-comp-label">
          ${escapeHtml(primary.label)}：<strong class="gut-sev-${sev}">${pct}%</strong>
          ${secondaryHtml}
        </span>
        <div class="gut-comp-track">
          <div class="gut-fill gut-sev-${sev}" style="width:${Math.min(100, Math.max(0, pct))}%"></div>
        </div>
        <span class="gut-comp-reset">重設倒數：<strong class="gut-sev-${sev}">${escapeHtml(countdown)}</strong></span>
      </div>
    `;

    bar.querySelector('[data-gut-action="refresh"]')?.addEventListener("click", (e) => {
      e.stopPropagation();
      requestQuotaFetch();
    });
  }

  function renderAll() {
    ensureMounted();
    renderSidebar();
    renderComposerBar();
  }

  // ---- Message Wiring ------------------------------------------------------

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== SRC_IN) return;

    if (msg.type === "QUOTA_ROWS") {
      isRefreshing = false;
      const meta = detectAccountMeta();
      const authIndex = msg.authIndex != null ? Number(msg.authIndex) : getAuthIndex();
      // Optimistically update locally first so UI feels instantaneous
      currentUsage = Parser.mergeUsage(
        currentUsage,
        msg.rows,
        {
          authIndex,
          jsfData: msg.jsfData || null,
          full: Boolean(msg.full),
          source: msg.fetchSource || "active",
          accountLabel: meta.accountLabel,
          tierLabel: meta.tierLabel
        },
        Date.now()
      );
      renderAll();
      // Persist via background service worker & update toolbar badge
      sendRuntime({
        type: "QUOTA_RAW_UPDATE",
        authIndex,
        jsfData: msg.jsfData || null,
        rows: msg.rows,
        full: Boolean(msg.full),
        source: msg.fetchSource || "active",
        accountLabel: meta.accountLabel,
        tierLabel: meta.tierLabel
      });
    } else if (msg.type === "QUOTA_ERROR") {
      isRefreshing = false;
      const authIndex = msg.authIndex != null ? Number(msg.authIndex) : getAuthIndex();
      if (!currentUsage) {
        currentUsage = { authIndex, error: msg.error };
      } else {
        currentUsage = Object.assign({}, currentUsage, { error: msg.error });
      }
      renderAll();
      sendRuntime({ type: "QUOTA_FETCH_ERROR", authIndex, error: msg.error });
    } else if (msg.type === "GENERATION_DONE") {
      clearTimeout(refreshAfterGenTimer);
      refreshAfterGenTimer = setTimeout(() => {
        requestQuotaFetch();
      }, 2200);
    } else if (msg.type === "INJECTOR_READY") {
      setTimeout(requestQuotaFetch, 600);
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === "TRIGGER_REFRESH") {
      requestQuotaFetch();
      sendResponse({ ok: true });
    } else if (msg.type === "USAGE_UPDATED" && msg.usage) {
      if (Number(msg.usage.authIndex) === getAuthIndex()) {
        currentUsage = msg.usage;
        isRefreshing = false;
        renderAll();
      }
    } else if (msg.type === "SETTINGS_UPDATED" && msg.settings) {
      currentSettings = Object.assign({}, currentSettings, msg.settings);
      renderAll();
    }
  });

  // ---- Lifecycle & Observers -----------------------------------------------

  function scheduleMount() {
    clearTimeout(mountDebounceTimer);
    mountDebounceTimer = setTimeout(() => {
      const { didCreateSide, didCreateComp } = ensureMounted();
      if (didCreateSide) renderSidebar();
      if (didCreateComp) renderComposerBar();
    }, 180);
  }

  async function init() {
    const state = await sendRuntime({ type: "GET_STATE" });
    if (state && state.ok) {
      if (state.settings) {
        currentSettings = Object.assign({}, currentSettings, state.settings);
      }
      const idx = String(getAuthIndex());
      if (state.accounts && state.accounts[idx]) {
        currentUsage = state.accounts[idx];
      }
    }

    renderAll();
    // Kick off initial live quota fetch once page tokens have settled
    setTimeout(requestQuotaFetch, 900);

    // Keep countdowns ticking every 30s without network traffic
    setInterval(() => {
      if (currentUsage) {
        renderSidebar();
        renderComposerBar();
      }
    }, 30000);

    // Re-mount cleanly across Gemini SPA DOM re-renders (ignoring mutations inside our own widgets)
    const observer = new MutationObserver((mutations) => {
      const relevant = mutations.some((m) => {
        const t = m.target;
        if (!(t instanceof Element)) return true;
        return !t.closest(`#${SIDEBAR_ID}, #${COMPOSER_ID}`);
      });
      if (relevant) scheduleMount();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // Watch body class/style changes for light/dark theme toggle
    const themeObserver = new MutationObserver(() => {
      scheduleMount();
    });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
  }

  init();
})();
