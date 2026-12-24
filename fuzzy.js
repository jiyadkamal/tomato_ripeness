/**
 * Two-input / one-output Mamdani Fuzzy Inference System in plain JS.
 * Direct port of fuzztomato/fuzzy.py with full rule & aggregation curve output.
 */
(function (global) {
  const Y_STEP = 0.25;
  const Y_LEN = 401; // 0..100 in 0.25 increments for smooth centroid & plotting
  const Y_GRID = new Float64Array(Y_LEN);
  for (let i = 0; i < Y_LEN; i++) Y_GRID[i] = i * Y_STEP;

  function tri(x, a, b, c) {
    const left = b > a ? (x - a) / Math.max(b - a, 1e-9) : x >= a ? 1 : 0;
    const right = c > b ? (c - x) / Math.max(c - b, 1e-9) : x <= c ? 1 : 0;
    return Math.max(0, Math.min(1, Math.min(left, right)));
  }

  const IN_MF = {
    low: [0, 0, 0.5],
    med: [0, 0.5, 1],
    high: [0.5, 1, 1],
  };

  const OUT_MF = {
    unripe: [0, 0, 50],
    trans: [30, 50, 70],
    ripe: [50, 100, 100],
  };

  // Precompute output triangular curves across Y_GRID
  const OUT_CURVES = {};
  for (const [term, [a, b, c]] of Object.entries(OUT_MF)) {
    const arr = new Float64Array(Y_LEN);
    for (let i = 0; i < Y_LEN; i++) arr[i] = tri(Y_GRID[i], a, b, c);
    OUT_CURVES[term] = arr;
  }

  // Exact 9-rule Mamdani rule base (abstract's 8 rules + Rule 9 High/High -> Transitional)
  const RULES = [
    ["high", "low", "ripe"],
    ["high", "med", "ripe"],
    ["med", "low", "ripe"],
    ["low", "high", "unripe"],
    ["med", "high", "unripe"],
    ["low", "med", "unripe"],
    ["med", "med", "trans"],
    ["low", "low", "unripe"],
    ["high", "high", "trans"],
  ];

  function infer(ripe, unripe) {
    const r = {
      low: tri(ripe, ...IN_MF.low),
      med: tri(ripe, ...IN_MF.med),
      high: tri(ripe, ...IN_MF.high),
    };
    const u = {
      low: tri(unripe, ...IN_MF.low),
      med: tri(unripe, ...IN_MF.med),
      high: tri(unripe, ...IN_MF.high),
    };

    const agg = new Float64Array(Y_LEN);
    const fired = [];

    for (let idx = 0; idx < RULES.length; idx++) {
      const [rt, ut, out] = RULES[idx];
      const w = Math.min(r[rt], u[ut]);
      if (w > 0) {
        fired.push({
          rule: idx + 1,
          ripe: rt,
          unripe: ut,
          out,
          strength: Math.round(w * 1000) / 1000,
        });
        const curve = OUT_CURVES[out];
        for (let k = 0; k < Y_LEN; k++) {
          const clipped = w < curve[k] ? w : curve[k];
          if (clipped > agg[k]) agg[k] = clipped;
        }
      }
    }

    let num = 0;
    let den = 0;
    for (let k = 0; k < Y_LEN; k++) {
      const a = agg[k];
      num += Y_GRID[k] * a;
      den += a;
    }
    const score = den > 0 ? num / den : 50.0;

    return {
      score,
      fuzzy: {
        ripe_mu: r,
        unripe_mu: u,
        fired,
        agg: Array.from(agg),
        y_step: Y_STEP,
      },
    };
  }

  global.FuzzLogic = {
    IN_MF,
    OUT_MF,
    RULES,
    tri,
    infer,
  };
})(window);
