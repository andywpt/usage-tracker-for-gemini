// background.js — MV3 Service Worker for Gemini Usage Tracker.
// Maintains per-account (/u/<N>/) usage state, toolbar badge, and polling alarms.

"use strict";

importScripts("quota-parser.js");

const Parser = self.GeminiQuotaParser;

const POLL_ALARM = "gut-poll-alarm";
const STORAGE_KEYS = {
  accounts: "gut_accounts",
  settings: "gut_settings"
};

const DEFAULT_SETTINGS = {
  showSidebar: true,
  showComposerBar: false,
  pollMinutes: 1
};

async function getSettings() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.settings);
  return Object.assign({}, DEFAULT_SETTINGS, res[STORAGE_KEYS.settings] || {});
}

async function saveSettings(patch) {
  const next = Object.assign({}, await getSettings(), patch || {});
  next.pollMinutes = Math.max(1, Math.min(30, Number(next.pollMinutes) || 1));
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: next });
  await scheduleAlarm(next.pollMinutes);
  await broadcastToGeminiTabs({ type: "SETTINGS_UPDATED", settings: next });
  return next;
}

async function getAccounts() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.accounts);
  return res[STORAGE_KEYS.accounts] || {};
}

async function saveAccountUsage(authIndex, usageObj) {
  const accounts = await getAccounts();
  accounts[String(authIndex)] = usageObj;
  await chrome.storage.local.set({ [STORAGE_KEYS.accounts]: accounts });
  return accounts;
}

async function scheduleAlarm(minutes) {
  await chrome.alarms.clear(POLL_ALARM);
  chrome.alarms.create(POLL_ALARM, { periodInMinutes: minutes });
}

async function clearBadge() {
  try {
    await chrome.action.setBadgeText({ text: "" });
  } catch (_) {}
}

async function broadcastToGeminiTabs(message) {
  const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
  for (const tab of tabs) {
    if (!tab.id) continue;
    chrome.tabs.sendMessage(tab.id, message).catch(() => {});
  }
}

async function pollOpenGeminiTabs() {
  const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
  // Only poll one tab per authIndex to avoid duplicate requests.
  const seenAuth = new Set();
  for (const tab of tabs) {
    if (!tab.id || !tab.url) continue;
    const idx = Parser.authIndexFromUrl(tab.url);
    if (seenAuth.has(idx)) continue;
    seenAuth.add(idx);
    chrome.tabs.sendMessage(tab.id, { type: "TRIGGER_REFRESH" }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const settings = await getSettings();
  await scheduleAlarm(settings.pollMinutes);
  await clearBadge();
});

chrome.runtime.onStartup.addListener(async () => {
  const settings = await getSettings();
  await scheduleAlarm(settings.pollMinutes);
  await clearBadge();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM) {
    pollOpenGeminiTabs();
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "QUOTA_RAW_UPDATE") {
    (async () => {
      const authIndex =
        msg.authIndex != null
          ? Number(msg.authIndex)
          : Parser.authIndexFromUrl(sender.tab && sender.tab.url);
      const accounts = await getAccounts();
      const prev = accounts[String(authIndex)] || null;
      const merged = Parser.mergeUsage(
        prev,
        msg.rows,
        {
          authIndex,
          jsfData: msg.jsfData || null,
          full: Boolean(msg.full),
          source: msg.source || "active",
          accountLabel: msg.accountLabel || "",
          tierLabel: msg.tierLabel || ""
        },
        Date.now()
      );
      await saveAccountUsage(authIndex, merged);
      // Sync all tabs sharing the same authIndex.
      const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
      for (const tab of tabs) {
        if (!tab.id || !tab.url) continue;
        if (Parser.authIndexFromUrl(tab.url) === authIndex) {
          chrome.tabs.sendMessage(tab.id, { type: "USAGE_UPDATED", usage: merged }).catch(() => {});
        }
      }
      sendResponse({ ok: true, usage: merged });
    })();
    return true;
  }

  if (msg.type === "QUOTA_FETCH_ERROR") {
    (async () => {
      const authIndex =
        msg.authIndex != null
          ? Number(msg.authIndex)
          : Parser.authIndexFromUrl(sender.tab && sender.tab.url);
      const accounts = await getAccounts();
      const prev = accounts[String(authIndex)] || { authIndex };
      const updated = Object.assign({}, prev, {
        error: msg.error || "fetch_failed",
        errorAt: Date.now()
      });
      await saveAccountUsage(authIndex, updated);
      sendResponse({ ok: true, usage: updated });
    })();
    return true;
  }

  if (msg.type === "GET_STATE") {
    (async () => {
      const [accounts, settings, activeTabs] = await Promise.all([
        getAccounts(),
        getSettings(),
        chrome.tabs.query({ active: true, lastFocusedWindow: true })
      ]);
      const activeTab = activeTabs[0] || null;
      const isGeminiTab = Boolean(
        activeTab && activeTab.url && activeTab.url.startsWith("https://gemini.google.com/")
      );
      const activeAuthIndex = isGeminiTab
        ? Parser.authIndexFromUrl(activeTab.url)
        : null;
      sendResponse({
        ok: true,
        accounts,
        settings,
        isGeminiTab,
        activeAuthIndex,
        activeTabId: activeTab ? activeTab.id : null
      });
    })();
    return true;
  }

  if (msg.type === "UPDATE_SETTINGS") {
    saveSettings(msg.patch).then((settings) => sendResponse({ ok: true, settings }));
    return true;
  }

  if (msg.type === "REQUEST_TAB_REFRESH") {
    (async () => {
      const targetAuth = msg.authIndex != null ? Number(msg.authIndex) : null;
      const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
      let target = null;
      if (msg.tabId) {
        target = tabs.find((t) => t.id === msg.tabId) || null;
      }
      if (!target && targetAuth !== null) {
        target = tabs.find((t) => t.url && Parser.authIndexFromUrl(t.url) === targetAuth) || null;
      }
      if (!target) {
        target = tabs.find((t) => t.active) || tabs[0] || null;
      }
      if (!target || !target.id) {
        sendResponse({ ok: false, error: "no_gemini_tab" });
        return;
      }
      try {
        await chrome.tabs.sendMessage(target.id, { type: "TRIGGER_REFRESH" });
        sendResponse({ ok: true });
      } catch (_) {
        sendResponse({ ok: false, error: "tab_unreachable" });
      }
    })();
    return true;
  }
});
