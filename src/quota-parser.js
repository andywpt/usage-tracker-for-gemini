// quota-parser.js — Pure parsing & formatting utilities for Gemini jSf9Qc (primary)
// and qpEbW (fallback) quota responses.
// Works in browser content scripts, MV3 service worker (importScripts), and Node.js tests.

(function (root) {
  "use strict";

  const COMPUTE_ACTION = 2;
  const SHORT_WINDOW_MAX_MS = 6 * 60 * 60 * 1000;
  const PRO_QUOTA_5H = 2400;
  const PRO_QUOTA_7D = 48384;

  function toNum(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function tsToMs(t) {
    if (!Array.isArray(t) || typeof t[0] !== "number") return null;
    return t[0] * 1000 + Math.round((t[1] || 0) / 1e6);
  }

  function inferTierFromCapacity(shortWin, weeklyWin) {
    let ratio = null;
    if (weeklyWin && weeklyWin.limit && weeklyWin.limit > 0) {
      ratio = weeklyWin.limit / PRO_QUOTA_7D;
    } else if (shortWin && shortWin.limit && shortWin.limit > 0) {
      ratio = shortWin.limit / PRO_QUOTA_5H;
    }
    if (ratio === null) return "";
    if (Math.abs(ratio - 20) <= 3) return "Ultra 20x";
    if (Math.abs(ratio - 5) <= 0.75) return "Ultra 5x";
    if (Math.abs(ratio - 1) <= 0.15) return "Pro";
    if (Math.abs(ratio - 0.5) <= 0.08) return "Plus";
    return "";
  }

  // ---- Primary RPC: jSf9Qc -------------------------------------------------
  // Response: [planId, [[remaining, percentFloat(0..1), windowType, [[resetSec, resetNano]]], ...], false]
  //   windowType 1 = 5-hour rolling window
  //   windowType 2 = weekly limit
  function parseJSf9Qc(data, now) {
    if (!Array.isArray(data) || !Array.isArray(data[1])) return null;
    const ts = typeof now === "number" ? now : Date.now();
    let shortWin = null;
    let weeklyWin = null;

    for (const w of data[1]) {
      if (!Array.isArray(w)) continue;
      const remaining = toNum(w[0]);
      const rawPct = toNum(w[1]);
      const windowType = toNum(w[2]);
      if (rawPct === null) continue;

      // jSf9Qc returns 0..1 float (e.g. 0.0715 -> 7%); handle >1 gracefully just in case.
      const frac = rawPct <= 1 ? rawPct : rawPct / 100;
      const pct = Math.max(0, Math.min(100, Math.round(frac * 100)));
      const resetPair = Array.isArray(w[3]) ? w[3][0] : null;
      const resetsAt = tsToMs(resetPair);
      const limit =
        remaining !== null && frac >= 0 && frac < 0.99
          ? Math.round(remaining / (1 - frac))
          : null;

      const entry = {
        pct,
        resetsAt,
        remaining,
        limit,
        unit: windowType,
        stale: Boolean(resetsAt && resetsAt < ts)
      };
      if (entry.stale) entry.pct = 0;

      if (windowType === 1) {
        shortWin = entry;
      } else if (windowType === 2) {
        weeklyWin = entry;
      }
    }

    if (!shortWin && !weeklyWin) return null;
    return {
      planId: data[0] || null,
      compute: { short: shortWin, weekly: weeklyWin },
      tierLabel: inferTierFromCapacity(shortWin, weeklyWin)
    };
  }

  // ---- Fallback RPC: qpEbW -------------------------------------------------
  function parseRow(r) {
    if (!Array.isArray(r)) return null;
    const ctx = Array.isArray(r[0]) ? r[0] : [];
    const action = toNum(ctx[1]);
    if (action === null) return null;
    const rawPct = toNum(r[2]);
    const a = toNum(r[4]);
    const b = toNum(r[5]);
    let limit = null;
    let remaining = null;
    if (a !== null && b !== null) {
      limit = Math.max(a, b);
      remaining = Math.min(a, b);
    } else {
      remaining = a;
      limit = b;
    }
    return {
      mode: toNum(ctx[0]),
      action,
      unit: toNum(r[1]),
      pct: rawPct === null ? 0 : Math.max(0, Math.min(100, rawPct)),
      resetsAt: tsToMs(r[3]),
      remaining,
      limit
    };
  }

  function classifyCompute(rows, now) {
    const comp = rows.filter((r) => r.action === COMPUTE_ACTION);
    if (!comp.length) return null;

    const byUnit = new Map();
    for (const r of comp) {
      byUnit.set(r.unit, r);
    }
    const list = Array.from(byUnit.values()).sort(
      (a, b) => (a.resetsAt || 0) - (b.resetsAt || 0)
    );

    let shortWin = null;
    let weeklyWin = null;

    if (list.length >= 2) {
      shortWin = list[0];
      weeklyWin = list[list.length - 1];
    } else {
      const only = list[0];
      const dist = only.resetsAt ? only.resetsAt - now : 0;
      if (dist > SHORT_WINDOW_MAX_MS) {
        weeklyWin = only;
      } else {
        shortWin = only;
      }
    }

    const pick = (r) =>
      r
        ? {
            pct: r.pct,
            resetsAt: r.resetsAt,
            unit: r.unit,
            remaining: r.remaining,
            limit: r.limit,
            stale: false
          }
        : null;

    return {
      short: pick(shortWin),
      weekly: pick(weeklyWin)
    };
  }

  function mergeUsage(prev, rawRows, meta, now) {
    const ts = typeof now === "number" ? now : Date.now();
    const rows = (rawRows || []).map(parseRow).filter(Boolean);
    const authIndex =
      meta && meta.authIndex != null
        ? Number(meta.authIndex)
        : prev && prev.authIndex != null
        ? Number(prev.authIndex)
        : 0;

    const sameAccount = prev && Number(prev.authIndex) === authIndex;
    const keep = Boolean(sameAccount && !(meta && meta.full));

    const next = {
      authIndex,
      accountLabel:
        (meta && meta.accountLabel) || (sameAccount && prev.accountLabel) || "",
      tierLabel:
        (meta && meta.tierLabel) || (sameAccount && prev.tierLabel) || "",
      fetchedAt: ts,
      source: (meta && meta.source) || "unknown",
      error: null,
      compute: keep && prev.compute ? { short: prev.compute.short, weekly: prev.compute.weekly } : null,
      counters: {}
    };

    if (keep && prev.counters) {
      for (const [k, c] of Object.entries(prev.counters)) {
        if (c && c.resetsAt && c.resetsAt < ts) continue;
        next.counters[k] = c;
      }
    }

    // Priority: fresh jSf9Qc > fresh qpEbW > kept previous window (partial sniff)
    const jsfParsed = meta && meta.jsfData ? parseJSf9Qc(meta.jsfData, ts) : null;
    const jsfComp = jsfParsed && jsfParsed.compute ? jsfParsed.compute : null;
    const qpComp = classifyCompute(rows, ts);
    if (jsfComp || qpComp) {
      next.compute = {
        short:
          (jsfComp && jsfComp.short) ||
          (qpComp && qpComp.short) ||
          (next.compute && next.compute.short) ||
          null,
        weekly:
          (jsfComp && jsfComp.weekly) ||
          (qpComp && qpComp.weekly) ||
          (next.compute && next.compute.weekly) ||
          null
      };
      if (jsfParsed && jsfParsed.tierLabel) {
        next.tierLabel = jsfParsed.tierLabel;
      } else if (!next.tierLabel) {
        next.tierLabel = inferTierFromCapacity(next.compute.short, next.compute.weekly);
      }
    }

    if (next.compute) {
      for (const k of ["short", "weekly"]) {
        const w = next.compute[k];
        if (w && w.resetsAt && w.resetsAt < ts) {
          next.compute[k] = Object.assign({}, w, { pct: 0, stale: true });
        }
      }
    }

    for (const r of rows) {
      if (r.action === COMPUTE_ACTION) continue;
      const key = `${r.mode}:${r.action}:${r.unit}`;
      next.counters[key] = r;
    }

    next.kind = next.compute
      ? "compute"
      : Object.keys(next.counters).length
      ? "counters"
      : "none";

    return next;
  }

  function getPrimaryWindow(usage, preferredMode) {
    if (!usage) return null;
    if (usage.compute) {
      const s = usage.compute.short;
      const w = usage.compute.weekly;
      if (preferredMode === "short" && s) return { key: "short", label: "5 小時", ...s };
      if (preferredMode === "weekly" && w) return { key: "weekly", label: "每週", ...w };
      if (s && w) {
        return w.pct >= s.pct
          ? { key: "weekly", label: "每週", ...w }
          : { key: "short", label: "5 小時", ...s };
      }
      if (w) return { key: "weekly", label: "每週", ...w };
      if (s) return { key: "short", label: "5 小時", ...s };
    }
    if (usage.counters) {
      let best = null;
      for (const c of Object.values(usage.counters)) {
        if (!c || !c.limit) continue;
        if (!best || c.pct > best.pct) best = c;
      }
      if (best) return { key: "counter", label: "配額", ...best };
    }
    return null;
  }

  function formatCountdown(resetsAt, now) {
    if (!resetsAt) return "—";
    const diffMs = resetsAt - (typeof now === "number" ? now : Date.now());
    if (diffMs <= 0) return "即將重設";

    const totalMin = Math.ceil(diffMs / 60000);
    if (totalMin < 60) {
      return `${totalMin} 分`;
    }
    const totalHours = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    if (totalHours < 24) {
      return mins > 0 ? `${totalHours} 小時 ${mins} 分` : `${totalHours} 小時`;
    }
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    return hours > 0 ? `${days} 天 ${hours} 小時` : `${days} 天`;
  }

  function formatResetTime(resetsAt) {
    if (!resetsAt) return "—";
    const d = new Date(resetsAt);
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    return `${mm}/${dd} ${hh}:${mi}`;
  }

  function getSeverity(pct) {
    if (pct >= 90) return "danger";
    if (pct >= 75) return "warn";
    return "ok";
  }

  function authIndexFromUrl(urlOrPath) {
    if (!urlOrPath) return 0;
    try {
      const path = urlOrPath.startsWith("http")
        ? new URL(urlOrPath).pathname
        : urlOrPath;
      const m = path.match(/^\/u\/(\d+)(?=\/|$)/);
      return m ? Number(m[1]) : 0;
    } catch (_) {
      return 0;
    }
  }

  const api = {
    COMPUTE_ACTION,
    SHORT_WINDOW_MAX_MS,
    parseJSf9Qc,
    inferTierFromCapacity,
    parseRow,
    classifyCompute,
    mergeUsage,
    getPrimaryWindow,
    formatCountdown,
    formatResetTime,
    getSeverity,
    authIndexFromUrl
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.GeminiQuotaParser = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
