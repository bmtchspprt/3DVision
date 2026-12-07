/**
 * Locator placement worker — importScripts all modules, run full Calculate flow.
 *
 * Two roles, same script:
 *  - Coordinator (message "calculate" from the page): runs the Calculate flow. Each hunt pass is split
 *    across a pool of sub-workers (one per spare CPU core) and merged so the answer is identical to a
 *    single-thread run (see mergePhaseResults in exhaustive-search.js). Falls back to single-thread
 *    when sub-workers are unavailable or fail.
 *  - Sub-worker (message "phase" from a coordinator): scores its share of one hunt pass.
 *
 * Page messages in:  { id, type:"calculate", vessel, fillPoints, maxScanners?, numScanners? } | { type:"cancel" }
 * Page messages out: { id, type:"progress"|"done"|"error"|"cancelled", ... }
 */
/* eslint-disable no-undef */
(function () {
  "use strict";

  var scripts = [
    "constants.js",
    "defs.js",
    "balls.js",
    "matrix.js",
    "algo-error-estimation.js",
    "geometry.js",
    "fuzzy.js",
    "fuzzy-tables.js",
    "search-radius.js",
    "error-estimation-calc.js",
    "error-estimation.js",
    "vessel-adapter.js",
    "exhaustive-search.js",
    "placement-full-flow.js",
  ];

  var base = self.location.href.replace(/[^/]+$/, "");
  var i;
  for (i = 0; i < scripts.length; i++) {
    importScripts(base + scripts[i]);
  }

  self.postMessage({ type: "ready" });

  var NS = self.LocatorPlacement;
  var cancelFlag = false;
  var lastProgressPost = 0;

  /* ---------------- Sub-worker role ---------------- */

  function onPhase(msg) {
    var lastPost = 0;
    try {
      var result = NS.runSearchPhase(msg.setup, msg.spec, msg.part, msg.parts, {
        onProgress: function (p) {
          var now = Date.now();
          if (now - lastPost < 200) return;
          lastPost = now;
          self.postMessage({ type: "phaseProgress", phaseId: msg.phaseId, part: msg.part, current: p.current, total: p.total });
        },
      });
      self.postMessage({ type: "phaseDone", phaseId: msg.phaseId, part: msg.part, result: result });
    } catch (err) {
      self.postMessage({ type: "phaseError", phaseId: msg.phaseId, part: msg.part, message: (err && err.message) || String(err) });
    }
  }

  /* ---------------- Coordinator role: worker pool ---------------- */

  var pool = null; // { workers: [Worker], size }
  var nextPhaseId = 1;
  var pendingPhase = null; // { phaseId, results, progress, resolve, reject, onProgress }

  function poolSize() {
    var cores = (self.navigator && self.navigator.hardwareConcurrency) || 1;
    var n = cores - 1; // leave a core for the page
    if (n > 8) n = 8;
    return n;
  }

  function destroyPool() {
    if (!pool) return;
    pool.workers.forEach(function (w) {
      try {
        w.terminate();
      } catch (e) {
        /* ignore */
      }
    });
    pool = null;
  }

  function failPending(err) {
    if (!pendingPhase) return;
    var p = pendingPhase;
    pendingPhase = null;
    p.reject(err);
  }

  function ensurePool() {
    if (pool) return pool;
    var size = poolSize();
    if (size < 2 || typeof Worker === "undefined") return null;
    var workers = [];
    try {
      for (var w = 0; w < size; w++) {
        var sub = new Worker(self.location.href);
        sub.onmessage = onSubMessage;
        sub.onerror = function (ev) {
          destroyPool();
          failPending(new Error((ev && ev.message) || "Placement sub-worker failed"));
        };
        workers.push(sub);
      }
    } catch (e) {
      workers.forEach(function (x) {
        try {
          x.terminate();
        } catch (e2) {
          /* ignore */
        }
      });
      return null;
    }
    pool = { workers: workers, size: size };
    return pool;
  }

  function onSubMessage(ev) {
    var msg = ev.data || {};
    var p = pendingPhase;
    if (!p || msg.phaseId !== p.phaseId) return; // "ready" and stale messages
    if (msg.type === "phaseProgress") {
      p.progress[msg.part] = msg;
      if (p.onProgress) {
        var cur = 0;
        var tot = 0;
        p.progress.forEach(function (q) {
          if (!q) return;
          cur += q.current || 0;
          if ((q.total || 0) > tot) tot = q.total;
        });
        p.onProgress({ current: cur, total: tot || 1, maxError: undefined });
      }
      return;
    }
    if (msg.type === "phaseError") {
      destroyPool();
      failPending(new Error(msg.message || "Placement sub-worker failed"));
      return;
    }
    if (msg.type === "phaseDone") {
      p.results[msg.part] = msg.result;
      p.remaining--;
      if (p.remaining === 0) {
        pendingPhase = null;
        p.resolve(NS.mergePhaseResults(p.results));
      }
    }
  }

  /* runPhase(spec, setup, onProgress) for runPlacementFullFlowAsync: one hunt pass on the pool. */
  function runPhaseOnPool(spec, setup, onProgress) {
    return new Promise(function (resolve, reject) {
      if (cancelFlag) {
        reject(Object.assign(new Error("cancelled"), { cancelled: true }));
        return;
      }
      var pl = ensurePool();
      if (!pl) {
        reject(new Error("no pool"));
        return;
      }
      var phaseId = nextPhaseId++;
      pendingPhase = {
        phaseId: phaseId,
        results: new Array(pl.size),
        progress: new Array(pl.size),
        remaining: pl.size,
        resolve: resolve,
        reject: reject,
        onProgress: onProgress,
      };
      for (var part = 0; part < pl.size; part++) {
        pl.workers[part].postMessage({ type: "phase", phaseId: phaseId, setup: setup, spec: spec, part: part, parts: pl.size });
      }
    });
  }

  function flowOptions(msg, id) {
    return {
      vessel: msg.vessel,
      fillPoints: msg.fillPoints || [],
      emptyPoints: msg.emptyPoints || [],
      numScanners: msg.numScanners || 1,
      maxScanners: msg.maxScanners != null ? msg.maxScanners : 3,
      allSteps: msg.allSteps !== false,
      shouldCancel: function () {
        return cancelFlag;
      },
      onProgress: function (p) {
        var now = Date.now();
        if (now - lastProgressPost < 150 && p.overall < 0.99) return;
        lastProgressPost = now;
        self.postMessage({
          id: id,
          type: "progress",
          stage: p.stage,
          maxStages: p.maxStages,
          current: p.current,
          total: p.total,
          maxError: p.maxError,
          overall: p.overall,
        });
      },
    };
  }

  function postDone(id, result) {
    if (cancelFlag) {
      self.postMessage({ id: id, type: "cancelled" });
      return;
    }
    self.postMessage({
      id: id,
      type: "done",
      scanners: result.scanners,
      maxError: result.maxError,
      numScanners: result.numScanners,
      stages: result.stages,
    });
  }

  function postError(id, err) {
    if (err && err.cancelled) {
      self.postMessage({ id: id, type: "cancelled" });
      return;
    }
    self.postMessage({ id: id, type: "error", message: (err && err.message) || String(err) });
  }

  function onCalculate(msg) {
    cancelFlag = false;
    lastProgressPost = 0;
    var id = msg.id;
    if (!NS || !NS.runPlacementFullFlow) {
      postError(id, new Error("Locator placement modules not loaded"));
      return;
    }
    self.postMessage({
      id: id,
      type: "progress",
      stage: msg.numScanners || 1,
      maxStages: msg.maxScanners != null ? msg.maxScanners : msg.numScanners || 1,
      current: 0,
      total: 1,
      overall: 0,
    });
    function runSingleThread() {
      try {
        postDone(id, NS.runPlacementFullFlow(flowOptions(msg, id)));
      } catch (err) {
        postError(id, err);
      }
    }
    if (!NS.runPlacementFullFlowAsync || !ensurePool()) {
      runSingleThread();
      return;
    }
    NS.runPlacementFullFlowAsync(flowOptions(msg, id), runPhaseOnPool).then(
      function (result) {
        postDone(id, result);
      },
      function (err) {
        if (cancelFlag || (err && err.cancelled)) {
          self.postMessage({ id: id, type: "cancelled" });
          return;
        }
        /* Pool trouble: same Calculate on one thread (identical answer, just slower). */
        destroyPool();
        runSingleThread();
      }
    );
  }

  self.onmessage = function (ev) {
    var msg = ev.data || {};
    if (msg.type === "phase") {
      onPhase(msg);
      return;
    }
    if (msg.type === "cancel") {
      cancelFlag = true;
      destroyPool();
      failPending(Object.assign(new Error("cancelled"), { cancelled: true }));
      return;
    }
    if (msg.type === "calculate") onCalculate(msg);
  };
})();
