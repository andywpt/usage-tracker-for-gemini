// page-injector.js — Runs in gemini.google.com MAIN world (document_start).
// 1) Calls Gemini usage RPC jSf9Qc (returns both 5-hour and weekly windows)
//    with qpEbW fallback, using the active tab's /u/<N>/ path & WIZ_global_data tokens.
// 2) Passively observes Gemini's own fetch/XHR quota & StreamGenerate calls
//    so the UI updates immediately after every Gemini response.

(() => {
  "use strict";
  if (window.__gutInjectorReady) return;
  window.__gutInjectorReady = true;

  const SRC_OUT = "gut-injector";
  const SRC_IN = "gut-content";
  const RPC_USAGE = "jSf9Qc";
  const RPC_QUOTA = "qpEbW";
  const ARGS_COMPUTE = JSON.stringify([[[1, 2]]]);
  const BATCH_RE = /\/batchexecute\b/;
  const GEN_RE = /\/StreamGenerate\b/;

  const nativeFetch = window.fetch.bind(window);
  let reqSeq = Math.floor(Math.random() * 9000) + 1000;
  let inFlight = null;

  function authPrefix() {
    const m = location.pathname.match(/^\/u\/(\d+)(?=\/|$)/);
    return m ? m[0] : "";
  }

  function authIndex() {
    const m = location.pathname.match(/^\/u\/(\d+)(?=\/|$)/);
    return m ? Number(m[1]) : 0;
  }

  function post(type, payload) {
    try {
      window.postMessage(
        Object.assign({}, payload || {}, { source: SRC_OUT, type, authIndex: authIndex() }),
        location.origin
      );
    } catch (_) {}
  }

  function parseBatch(text) {
    const out = [];
    if (typeof text !== "string") return out;
    for (const rawLine of text.split("\n")) {
      const s = rawLine.trim();
      if (!s.startsWith("[")) continue;
      let arr;
      try {
        arr = JSON.parse(s);
      } catch (_) {
        continue;
      }
      if (!Array.isArray(arr)) continue;
      for (const env of arr) {
        if (!Array.isArray(env) || env[0] !== "wrb.fr") continue;
        let data = null;
        if (typeof env[2] === "string") {
          try {
            data = JSON.parse(env[2]);
          } catch (_) {}
        }
        out.push({
          rpc: env[1],
          data,
          error: Array.isArray(env[5]) ? env[5][0] : null
        });
      }
    }
    return out;
  }

  function extractFromBatch(text) {
    let jsfData = null;
    const rows = [];
    let sawAny = false;
    let error = null;

    for (const item of parseBatch(text)) {
      if (item.rpc === RPC_USAGE) {
        sawAny = true;
        if (item.error != null) {
          error = `rpc_${item.error}`;
        } else if (Array.isArray(item.data)) {
          jsfData = item.data;
        }
      } else if (item.rpc === RPC_QUOTA) {
        sawAny = true;
        if (item.error != null) {
          if (!error) error = `rpc_${item.error}`;
        } else if (Array.isArray(item.data) && Array.isArray(item.data[0])) {
          rows.push(...item.data[0]);
        }
      }
    }
    return { sawAny, jsfData, rows, error };
  }

  async function callRpc(rpcId, args, sourcePath) {
    const W = window.WIZ_global_data || {};
    const at = W.SNlM0e;
    if (!at) throw new Error("signed_out");

    const qs = new URLSearchParams({
      rpcids: rpcId,
      "source-path": sourcePath || "/usage",
      bl: W.cfb2h || "",
      "f.sid": W.FdrFJe || "",
      hl: document.documentElement.lang || "zh-TW",
      _reqid: String((reqSeq += 100000)),
      rt: "c"
    });

    const body = new URLSearchParams({
      "f.req": JSON.stringify([[[rpcId, args, null, "generic"]]]),
      at
    });

    const url = `${authPrefix()}/_/BardChatUi/data/batchexecute?${qs.toString()}`;
    const res = await nativeFetch(url, {
      method: "POST",
      credentials: "include",
      headers: {
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        "x-same-domain": "1"
      },
      body
    });

    if (res.status === 401 || res.status === 403) throw new Error("signed_out");
    if (!res.ok) throw new Error(`http_${res.status}`);
    return extractFromBatch(await res.text());
  }

  async function fetchFullQuota(requestId) {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        // Call jSf9Qc (both 5h + weekly windows) and qpEbW (fallback/supplement) in parallel.
        const [jsfRes, qpRes] = await Promise.allSettled([
          callRpc(RPC_USAGE, "[]", "/usage"),
          callRpc(RPC_QUOTA, ARGS_COMPUTE, "/app")
        ]);

        let jsfData = null;
        const rows = [];
        let firstErr = null;

        if (jsfRes.status === "fulfilled") {
          if (jsfRes.value.jsfData) jsfData = jsfRes.value.jsfData;
          if (jsfRes.value.error) firstErr = jsfRes.value.error;
        } else {
          firstErr = jsfRes.reason ? String(jsfRes.reason.message || jsfRes.reason) : "fetch_failed";
        }

        if (qpRes.status === "fulfilled") {
          if (qpRes.value.rows.length) rows.push(...qpRes.value.rows);
          if (qpRes.value.error && !firstErr) firstErr = qpRes.value.error;
        } else if (!firstErr) {
          firstErr = qpRes.reason ? String(qpRes.reason.message || qpRes.reason) : "fetch_failed";
        }

        if (!jsfData && !rows.length && firstErr) {
          post("QUOTA_ERROR", { requestId, error: firstErr });
        } else {
          post("QUOTA_ROWS", {
            requestId,
            jsfData,
            rows,
            full: true,
            fetchSource: "active"
          });
        }
      } catch (err) {
        post("QUOTA_ERROR", {
          requestId,
          error: err ? String(err.message || err) : "unknown_error"
        });
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  function handleSniffedBatch(url, resText) {
    if (!url.includes(RPC_USAGE) && !url.includes(RPC_QUOTA)) return;
    const parsed = extractFromBatch(resText);
    if (parsed.sawAny && (parsed.jsfData || parsed.rows.length)) {
      post("QUOTA_ROWS", {
        jsfData: parsed.jsfData,
        rows: parsed.rows,
        full: false,
        fetchSource: "sniff"
      });
    }
  }

  // Passively observe Gemini's own fetch & XHR calls without mutating requests/responses.
  window.fetch = function (...args) {
    const reqUrl =
      typeof args[0] === "string"
        ? args[0]
        : args[0] && typeof args[0].url === "string"
        ? args[0].url
        : "";
    const promise = nativeFetch(...args);

    if (BATCH_RE.test(reqUrl) && (reqUrl.includes(RPC_USAGE) || reqUrl.includes(RPC_QUOTA))) {
      promise
        .then((res) => {
          if (!res || !res.ok) return;
          return res.clone().text().then((text) => handleSniffedBatch(reqUrl, text));
        })
        .catch(() => {});
    } else if (GEN_RE.test(reqUrl)) {
      promise
        .then((res) => {
          if (!res || !res.body) {
            post("GENERATION_DONE", {});
            return;
          }
          const reader = res.clone().body.getReader();
          const pump = () =>
            reader.read().then(({ done }) => {
              if (done) {
                post("GENERATION_DONE", {});
                return;
              }
              return pump();
            });
          return pump();
        })
        .catch(() => {
          post("GENERATION_DONE", {});
        });
    }

    return promise;
  };

  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (_method, url) {
    try {
      this.__gutUrl = String(url || "");
    } catch (_) {}
    return origXhrOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    const u = this.__gutUrl || "";
    if (BATCH_RE.test(u) && (u.includes(RPC_USAGE) || u.includes(RPC_QUOTA))) {
      this.addEventListener("load", () => {
        try {
          if (this.responseType === "" || this.responseType === "text") {
            handleSniffedBatch(u, this.responseText);
          }
        } catch (_) {}
      });
    } else if (GEN_RE.test(u)) {
      this.addEventListener("loadend", () => {
        post("GENERATION_DONE", {});
      });
    }
    return origXhrSend.apply(this, arguments);
  };

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== SRC_IN) return;
    if (msg.type === "FETCH_QUOTA") {
      fetchFullQuota(msg.requestId);
    }
  });

  post("INJECTOR_READY", {});
})();
