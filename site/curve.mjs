// Exact projection of the archived RF onto log10 water concentration.
export function buildCurve({ fixed, trees }) {
  // Every fitted water split has a stable integer boundary; indices 0 and end
  // represent the two open tails. Accumulate each leaf's interval contribution.
  const { cuts: globalCuts, jumps: globalJumps, left, right, feature, threshold, value, cutIndex } = trees[0];
  const end = globalCuts.length + 1;
  const changes = new Float64Array(end + 1);
  const touched = new Uint8Array(end + 1);
  const nodes = [], lows = [], highs = [];
  for (const tree of trees) {
    nodes[0] = tree.root; lows[0] = 0; highs[0] = end;
    let size = 1;
    while (size) {
      const index = --size;
      let node = nodes[index];
      const lo = lows[index], hi = highs[index];
      while (feature[node] > 0) {
        node = fixed[feature[node]] <= threshold[node] ? left[node] : right[node];
      }
      if (feature[node] < 0) {
        const contribution = value[node] / trees.length;
        changes[lo] += contribution;
        changes[hi] -= contribution;
        touched[lo] = touched[hi] = 1;
        continue;
      }
      const cut = cutIndex[node];
      if (lo < cut) {
        nodes[size] = left[node]; lows[size] = lo; highs[size++] = Math.min(hi, cut);
      }
      if (cut < hi) {
        nodes[size] = right[node]; lows[size] = Math.max(lo, cut); highs[size++] = hi;
      }
    }
  }
  const cuts = [], jumps = [], factors = [10 ** changes[0]];
  let cumulative = changes[0];
  for (let i = 1; i < end; i++) {
    if (!touched[i]) continue;
    cuts.push(globalCuts[i - 1]);
    jumps.push(globalJumps[i - 1]);
    factors.push(10 ** (cumulative += changes[i]));
  }
  return curveFromSteps(cuts, jumps, factors);
}

export function curveFromSteps(cuts, jumps, factors) {
  return {
    cuts, jumps, factors,
    at(water) {
      const x = Math.fround(Math.log10(water));
      let lo = 0, hi = cuts.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cuts[mid] < x) lo = mid + 1;
        else hi = mid;
      }
      return factors[lo];
    },
  };
}

// The forest gives a constant BAF between water splits. The resulting ratio
// is linear on each piece, but it can jump in either direction at a split.
function firstCrossing(boundaries, slopes, target, ratioAt) {
  for (let i = 0; i < slopes.length; i++) {
    const end = boundaries[i + 1];
    const candidate = Math.max(boundaries[i], target / slopes[i]);
    const pad = 32 * Number.EPSILON;
    if (!Number.isFinite(candidate) || candidate > end * (1 + pad)) continue;
    // A split can still route to its left leaf at the exact upper endpoint.
    // Inspect adjacent float64 values at ties, using the forward model as arbiter.
    const start = Math.min(candidate, end * (1 - pad));
    if (ratioAt(start) >= target) return start;
    const value = new Float64Array([start]);
    const bits = new BigUint64Array(value.buffer);
    const stop = Math.min(candidate, end) * (1 + pad);
    while (value[0] < stop) {
      bits[0] += 1n;
      if (ratioAt(value[0]) >= target) return value[0];
    }
  }
  throw new RangeError("无法在模型曲线上定位预警线");
}

export function level(value) {
  if (value == null) return "待补数据";
  if (value <= 0.1) return "低于或达到提前预警线";
  return value <= 1 ? "提前预警" : "超过筛查参考值";
}

export function waterWarning(id, label, kind, weights, denominator, water, bounds, curveFor, entered = new Set(Object.keys(water))) {
  const members = Object.keys(weights);
  const missing = members.filter(c => !Object.hasOwn(water, c));
  const complete = missing.length === 0;
  const total = complete ? members.reduce((s, c) => s + water[c], 0) : null;
  const result = {
    id, label, kind, members, water_total: total,
    threshold_01: null, threshold_1: null, ratio: null, level: level(null),
    lower: null, upper: null, extrapolated: [], note: "",
  };
  if (denominator === null) {
    result.note = "当前摄食量为零，水体健康阈值不适用";
    if (complete) { result.ratio = 0; result.level = level(0); }
    return result;
  }
  if (complete) {
    let dose = 0;
    for (const c of members) {
      if (water[c] > 0) dose += water[c] * curveFor(c).at(water[c]) / 1000 * weights[c];
    }
    result.ratio = dose / denominator;
    result.level = level(result.ratio);
  }
  // An explicit single member determines the direction even at zero water.
  // With multiple members, never invent proportions from muscle measurements.
  const provided = members.filter(c => entered.has(c));
  let parts;
  if (members.length === 1 || provided.length === 1) {
    const c = members.length === 1 ? members[0] : provided[0];
    parts = [{ c, p: 1, weight: weights[c] }];
  } else if (complete && total > 0) {
    parts = members.filter(c => water[c] > 0).map(c => ({ c, p: water[c] / total, weight: weights[c] }));
  } else {
    result.note = "缺少组合水浓度配比";
    return result;
  }

  // Bounds describe the observed freshwater domain, never the search domain.
  const lower = Math.max(...parts.map(({ c, p }) => bounds[c][0] / p));
  const upper = Math.min(...parts.map(({ c, p }) => bounds[c][1] / p));
  if (lower <= upper) { result.lower = lower; result.upper = upper; }
  for (const t of parts) {
    t.curve = curveFor(t.c);
    t.i = 0;
    t.next = t.curve.jumps.length ? t.curve.jumps[0] / t.p : Infinity;
  }
  const ratioAt = x => {
    let dose = 0;
    for (const t of parts) {
      const w = x * t.p;
      dose += w * t.curve.at(w) / 1000 * t.weight;
    }
    return dose / denominator;
  };

  // Merge every positive split. The first and last pieces extend to 0 and
  // infinity respectively, even if the training ranges do not overlap.
  const boundaries = [0], slopes = [];
  while (true) {
    let end = Infinity, raw = 0;
    for (const t of parts) {
      end = Math.min(end, t.next);
      raw += t.p * t.weight * t.curve.factors[t.i];
    }
    slopes.push(raw / (1000 * denominator));
    boundaries.push(end);
    if (end === Infinity) break;
    for (const t of parts) {
      if (t.next === end) {
        t.i++;
        t.next = t.i < t.curve.jumps.length ? t.curve.jumps[t.i] / t.p : Infinity;
      }
    }
  }

  for (const [target, field] of [[0.1, "threshold_01"], [1, "threshold_1"]]) {
    const x = firstCrossing(boundaries, slopes, target, ratioAt);
    result[field] = x;
    if (x < lower || x > upper) result.extrapolated.push(target.toFixed(1));
  }
  result.note = result.extrapolated.length
    ? result.extrapolated.join("、") + " 线为淡水训练范围外的模型外推值"
    : "按当前配比首次达到或超过参考比例的水体浓度";
  return result;
}
