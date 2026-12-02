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

function firstCrossing(boundaries, slopes, target, atUpper) {
  if (slopes[0] * boundaries[0] > target) {
    return [null, "训练范围下界已超过该线，首次越线位置无法确定"];
  }
  for (let i = 0; i < slopes.length; i++) {
    const x = Math.max(boundaries[i], target / slopes[i]);
    if (x < boundaries[i + 1]) return [x, ""];
  }
  if (atUpper >= target) return [boundaries[boundaries.length - 1], ""];
  return [null, "训练范围内未到达该线"];
}

export function level(value) {
  if (value == null) return "待补数据";
  if (value <= 0.1) return "低于或达到提前预警线";
  return value <= 1 ? "提前预警" : "超过筛查参考值";
}

export function waterWarning(id, label, kind, weights, denominator, water, bounds, curveFor) {
  const members = Object.keys(weights);
  const missing = members.filter(c => !Object.hasOwn(water, c));
  const complete = missing.length === 0;
  const total = complete ? members.reduce((s, c) => s + water[c], 0) : null;
  const result = {
    id, label, kind, members, water_total: total,
    threshold_01: null, threshold_1: null, ratio: null, level: level(null),
    lower: null, upper: null, note: "",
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
  if (members.length > 1 && (!complete || total === 0)) {
    result.note = !complete ? "水体缺项：" + missing.join("、") : "各成员水体均为零，缺少反推所需的混合比例";
    return result;
  }
  const parts = members.filter(c => members.length === 1 || water[c] > 0).map(c => ({
    c, p: members.length === 1 ? 1 : water[c] / total, weight: weights[c],
  }));
  const lower = Math.max(...parts.map(({ c, p }) => bounds[c][0] / p));
  const upper = Math.min(...parts.map(({ c, p }) => bounds[c][1] / p));
  if (lower >= upper) {
    result.note = "按当前组成，各活跃成员的训练水浓度范围无共同区间";
    return result;
  }
  result.lower = lower; result.upper = upper;
  for (const part of parts) {
    part.curve = curveFor(part.c);
  }
  // Merge already sorted curves. The common one-chemical case simply visits
  // each step in the source curve once. No numerical threshold grid is used.
  const boundaries = [lower], slopes = [];
  for (const part of parts) {
    const { jumps } = part.curve;
    let i = 0;
    while (i < jumps.length && jumps[i] / part.p <= lower) i++;
    part.i = i;
    part.next = i < jumps.length ? jumps[i] / part.p : Infinity;
  }
  let start = lower;
  const scale = 1000 * denominator;
  while (start < upper) {
    let end = upper, raw = 0;
    for (const t of parts) {
      end = Math.min(end, t.next);
      raw += t.p * t.weight * t.curve.factors[t.i];
    }
    // Near-coincident knots can round their geometric midpoint back to one
    // endpoint. Match sklearn float32 tie handling there with the exact lookup.
    if (end - start <= 2e-13 * end) {
      const mid = Math.sqrt(start * end);
      raw = 0;
      for (const t of parts) raw += t.p * t.weight * t.curve.at(t.p * mid);
    }
    slopes.push(raw / scale);
    boundaries.push(end);
    start = end;
    for (const t of parts) {
      if (t.next === end) {
        t.i++;
        t.next = t.i < t.curve.jumps.length ? t.curve.jumps[t.i] / t.p : Infinity;
      }
    }
  }
  const notes = [];
  const atUpper = parts.reduce((s, t) => s + t.p * t.weight * t.curve.at(t.p * upper), 0) * upper / scale;
  for (const [target, field] of [[0.1, "threshold_01"], [1, "threshold_1"]]) {
    const [threshold, reason] = firstCrossing(boundaries, slopes, target, atUpper);
    result[field] = threshold;
    if (reason) notes.push(target + " 线：" + reason);
  }
  if (total !== null && total > 0 && (total < lower || total > upper)) {
    notes.push("当前水浓度超出反推区间");
  }
  result.note = notes.join("；") || "固定组内组成，取训练范围内第一次达到筛查线的总水浓度";
  return result;
}
