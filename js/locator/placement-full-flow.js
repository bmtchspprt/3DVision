/* LocatorPlacement.placementFullFlow
 * Auto-escalate scanner count: N=1 → if maxError>3.5 try N=2 → if >4.5 try N=3.
 */
(function (global) {
  "use strict";
  var NS = global.LocatorPlacement = global.LocatorPlacement || {};

  /*
   * Flow body as a generator: yields the options for each Calculate stage and receives its result,
   * so the same flow runs single-threaded (runPlacementFullFlow) or on a worker pool (…Async).
   */
  function* fullFlowSteps(opts) {
    var D = NS.DEFAULTS || {};
    var C = (global.LocatorAlgo && global.LocatorAlgo.Constants) || {};
    var stage1 = opts.maxErrorStage1 != null ? opts.maxErrorStage1 : (D.maxErrorStage1 || C.maxErrorStage1 || 3.5);
    var stage2 = opts.maxErrorStage2 != null ? opts.maxErrorStage2 : (D.maxErrorStage2 || C.maxErrorStage2 || 4.5);
    var maxN = opts.maxScanners != null ? opts.maxScanners : 3;
    var startN = opts.numScanners != null ? opts.numScanners : 1;
    var stages = [];
    var best = null;
    var n;

    for (n = startN; n <= maxN; n++) {
      if (opts.shouldCancel && opts.shouldCancel()) break;
      var runOpts = {};
      var k;
      for (k in opts) {
        if (Object.prototype.hasOwnProperty.call(opts, k)) runOpts[k] = opts[k];
      }
      runOpts.numScanners = n;
      (function (stageN) {
        if (opts.onProgress) {
          runOpts.onProgress = function (p) {
            var stageFrac = p.total > 0 ? p.current / p.total : 0;
            if (stageFrac > 1) stageFrac = 1;
            if (stageFrac < 0) stageFrac = 0;
            var overall = (stageN - startN + stageFrac) / (maxN - startN + 1);
            if (overall > 0.99) overall = 0.99;
            opts.onProgress({
              stage: stageN,
              maxStages: maxN,
              current: p.current,
              total: p.total,
              maxError: p.maxError,
              overall: overall,
            });
          };
        }
      })(n);
      var result = yield runOpts;
      stages.push({ numScanners: n, maxError: result.maxError, scanners: result.scanners });
      best = {
        scanners: result.scanners,
        maxError: result.maxError,
        numScanners: n,
        numCalc: result.numCalc,
        stages: stages
      };
      if (n === 1 && result.maxError > stage1 && maxN >= 2) continue;
      if (n === 2 && result.maxError > stage2 && maxN >= 3) continue;
      break;
    }
    return best || { scanners: [], maxError: NaN, numScanners: 0, stages: stages };
  }

  /**
   * @param {object} opts - same as runExhaustiveSearch, plus optional maxErrorStage1/2
   * @returns {{ scanners:[{x,y,z}], maxError:number, numScanners:number, stages:array }}
   */
  function runPlacementFullFlow(opts) {
    var it = fullFlowSteps(opts || {});
    var step = it.next();
    while (!step.done) step = it.next(NS.runExhaustiveSearch(step.value));
    return step.value;
  }

  /* Same flow; each stage's hunt passes go to runPhase(spec) (see exhaustive-search.js). */
  async function runPlacementFullFlowAsync(opts, runPhase) {
    var it = fullFlowSteps(opts || {});
    var step = it.next();
    while (!step.done) step = it.next(await NS.runExhaustiveSearchAsync(step.value, runPhase));
    return step.value;
  }

  NS.runPlacementFullFlow = runPlacementFullFlow;
  NS.runPlacementFullFlowAsync = runPlacementFullFlowAsync;
})(typeof self !== "undefined" ? self : (typeof globalThis !== "undefined" ? globalThis : this));
