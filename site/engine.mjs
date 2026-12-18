import { catalog, coverageData, defaultSteps, forestInputs } from "./model.mjs";
import references from "./references.json" with { type: "json" };
import { buildCurve, curveFromSteps, level, waterWarning } from "./curve.mjs";

export class InputError extends Error {}
export const metadata = () => ({ ...catalog, references: Object.fromEntries(
  Object.entries(references).map(([id, ref]) => [id, { ...ref, members: Object.keys(assessments[id]) }])
) });

const PFAS = ["PFOA", "PFOS", "PFNA", "PFHxS"];
const unitWeights = keys => Object.fromEntries(keys.map(key => [key, 1]));
const assessments = {
  PFAS4: unitWeights(PFAS), BPA: { BPA: 1 }, DBP_DEHP: { DBP: 5, DEHP: 1 },
  TCEP: { TCEP: 1 }, TPHP: { TPHP: 1 }, TNBP: { TNBP: 1 }, NP: { NP: 1 },
};
const cache = new Map();
const notSet = value => value == null || (typeof value === "string" && !value.trim());
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const has = (map, key) => Object.hasOwn(map, key);

function number(value, label, lower = 0, upper = 1e12, positive = false) {
  if (notSet(value)) return null;
  if (typeof value !== "number" && typeof value !== "string") throw new InputError(label + "须为有效数值");
  if (typeof value === "string" && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())) {
    throw new InputError(label + "须为有效数值");
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < lower || n > upper || (positive && n <= 0)) {
    throw new InputError(label + "须" + (positive ? "大于零并" : "") + "在 " + lower + " 至 " + upper + " 范围内");
  }
  return n;
}

function mapping(payload, key, allowed) {
  const values = has(payload, key) ? payload[key] : {};
  if (!object(values)) throw new InputError(key + " 应为对象");
  const bad = Object.keys(values).filter(k => !allowed.includes(k)).sort();
  if (bad.length) throw new InputError(key + " 含不支持的字段 " + bad.join(", "));
  return values;
}

function concentrations(payload, key, ids) {
  const result = {};
  for (const [c, raw] of Object.entries(mapping(payload, key, ids))) {
    const n = number(raw, c);
    if (n === null) continue;
    if (n > 0 && n < 1e-100) throw new InputError("输入的浓度过小，超出可计算的数值精度");
    result[c] = n;
  }
  return result;
}

function optionsFor(payload) {
  const options = {}, settings = {};
  for (const section of ["environment", "traits"]) {
    const list = catalog.optional_inputs.filter(i => i.section === section);
    const raw = mapping(payload, section, list.map(i => i.id));
    for (const spec of list) {
      const n = number(raw[spec.id], spec.label, spec.min, spec.max, ["length_cm", "weight_g"].includes(spec.id));
      if (n !== null) {
        options[spec.id] = n;
        if (spec.active) settings[spec.id] = n;
      }
    }
  }
  return { options, settings };
}

function curveProvider(fish, settings) {
  const curves = new Map();
  const scenario = JSON.stringify([fish, settings]);
  const isDefault = Object.keys(settings).length === 0;
  return id => {
    if (!curves.has(id)) {
      const key = scenario + id;
      let curve = cache.get(key);
      if (curve) {
        cache.delete(key);
      } else {
        if (isDefault) {
          const { cuts, jumps, factors } = defaultSteps(fish, id);
          curve = curveFromSteps(cuts, jumps, factors);
        } else {
          curve = buildCurve(forestInputs(fish, id, settings));
        }
        if (cache.size >= 512) cache.delete(cache.keys().next().value);
      }
      cache.set(key, curve);
      curves.set(id, curve);
    }
    return curves.get(id);
  };
}

// Keep assumed zeros distinct from explicit zeros and from measured muscle.
function completeGroups(payload, water, measured) {
  const marked = has(payload, "zero_filled") ? payload.zero_filled : [];
  if (!Array.isArray(marked) || marked.some(id => typeof id !== "string" ||
      !has(water, id) || water[id] !== 0 || has(measured, id))) {
    throw new InputError("补零标记与浓度不符");
  }
  const assumed = new Set(marked);
  const entered = new Set([...Object.keys(water), ...Object.keys(measured)].filter(id => !assumed.has(id)));
  if (!entered.size) throw new InputError("请至少填写一种物质的水浓度或实测肌肉浓度");
  const groups = new Set(catalog.chemicals.filter(c => entered.has(c.id)).map(c => c.group));
  const active = new Set(catalog.chemicals.filter(c => groups.has(c.group)).map(c => c.id));
  if (marked.some(id => !active.has(id))) throw new InputError("补零物质超出当前组合");
  for (const id of active) {
    if (entered.has(id)) continue;
    water[id] = 0;
    assumed.add(id);
  }
  return { entered, active, assumed };
}

function sourceNote(keys, measured, used, assumed) {
  const measuredUsed = keys.some(c => has(measured, c));
  const estimatedUsed = keys.some(c => has(used, c) && !has(measured, c) && !assumed.has(c));
  if (!measuredUsed && !estimatedUsed) return "未填按 0";
  const source = measuredUsed && estimatedUsed ? "实测肌肉与模型估计混合" :
    measuredUsed ? "实测肌肉" : "模型估计鱼体湿重";
  return source + (keys.some(id => assumed.has(id)) ? "，未填按 0" : "");
}

function aggregate(weights, values) {
  const members = Object.keys(weights);
  const missing = members.filter(c => !has(values, c));
  return {
    members, missing,
    mass: missing.length ? null : members.reduce((s, c) => s + weights[c] * values[c], 0),
  };
}

function selectedAssessments(payload, active, entered) {
  const keys = Object.keys(assessments);
  const targets = Object.fromEntries(keys.map(key => [
    key, [...new Set(references[key].alternatives.map(option => option.target).filter(Boolean))],
  ]));
  const custom = mapping(payload, "references", [...keys, ...Object.values(targets).flat()]);
  const selected = mapping(payload, "reference_choices", keys);
  const result = [];
  for (const [slot, group] of Object.entries(assessments)) {
    const ref = references[slot];
    const overrides = [slot, ...targets[slot]].filter(key => has(custom, key));
    if (overrides.length > 1 || (overrides.length && has(selected, slot))) {
      throw new InputError("同一组只能选一个单项或组合参考值");
    }
    const key = overrides[0];
    const single = key && key !== slot ? key : null;
    const override = key ? number(custom[key], single || ref.label, 1e-100, 1e12, true) : null;
    if (key && override === null) throw new InputError("请填写有效的自定义参考值");
    let option = null;
    if (has(selected, slot)) {
      option = ref.alternatives.find(item => item.code === selected[slot]);
      if (!option) throw new InputError("不支持该健康参考标准");
    } else if (!key && slot === "DBP_DEHP" && !has(payload, "zero_filled") && entered.has("DMP") &&
               !["DBP", "DEHP", "DEP"].some(id => entered.has(id))) {
      option = ref.alternatives.find(item => item.code === "dmp-epa15");
    }
    const target = single || option?.target;
    if (target && !active.has(target)) throw new InputError("请提供 " + target + " 的浓度");
    const weights = target ? { [target]: 1 } : group;
    if (!Object.keys(weights).some(id => active.has(id))) {
      if (key) throw new InputError("自定义参考值缺少对应的浓度");
      continue;
    }
    const isCustom = override !== null;
    result.push({
      id: target || slot, label: target ? target + "（单项）" : ref.label, weights,
      value: override ?? option?.value ?? ref.value, unit: target ? "ng/kg 体重/天" : ref.unit,
      source: isCustom ? "自定义" : option?.name ?? ref.source,
      url: isCustom ? "" : option?.url ?? ref.url,
      scope: isCustom ? "采用用户输入的参考值。" : option?.scope ?? ref.scope,
    });
  }
  return result;
}

function limitsFor(payload, fish) {
  const cfg = catalog.residue_config;
  let category = payload.residue_category || "auto";
  if (typeof category === "object" && !Object.keys(category).length) category = "auto";
  if (category === "auto") category = cfg.fish_categories[fish];
  if (typeof category !== "string" || !has(cfg.categories, category)) throw new InputError("请选择适用的残留限量类别");
  const limits = { ...cfg.categories[category].limits };
  const overrides = mapping(payload, "residue_limits", [...PFAS, "SUM"]);
  for (const [key, raw] of Object.entries(overrides)) {
    const value = number(raw, key + " 肌肉残留限量", 1e-100, 1e12, true);
    if (value !== null) limits[key] = value;
  }
  return { category, limits };
}

function chemicalRows(fish, water, measured, active, body, intake, curveFor, assumed) {
  const used = {}, bounds = {}, rows = [];
  for (const { id, name, group } of catalog.chemicals) {
    const cv = coverageData[fish][id];
    const lo = Number(cv.water_training_min), hi = Number(cv.water_training_max);
    const freshLo = Number(cv.freshwater_water_min), freshHi = Number(cv.freshwater_water_max);
    bounds[id] = [freshLo, freshHi];
    if (!active.has(id)) continue;
    const w = water[id] ?? null;
    const baf = w !== null && w > 0 ? curveFor(id).at(w) : null;
    const predicted = w === null ? null : (w === 0 ? 0 : w * baf / 1000);
    used[id] = measured[id] ?? predicted;
    const pairCount = Number(cv.training_fish_chemical_records);
    let scope;
    if (assumed.has(id)) scope = "未填写浓度，按 0 计算";
    else if (w === null) scope = "仅录入实测肌肉";
    else if (w === 0) scope = "录入水浓度为零，按零水情景折算";
    else if (w < lo || w > hi) scope = "水浓度超出该物质的全部训练范围";
    else if (w < freshLo || w > freshHi) scope = "水浓度超出该物质的淡水训练范围";
    else scope = "水浓度在该物质淡水训练范围内";
    if (!pairCount) scope += "；该鱼种与物质组合缺少直接训练记录";
    rows.push({ id, name, group, water: w, predicted, measured: measured[id] ?? null, used: used[id],
      zero_filled: assumed.has(id), source: sourceNote([id], measured, used, assumed), edi: used[id] * intake / body, baf, coverage: scope,
      training_min: lo, training_max: hi, freshwater_min: freshLo, freshwater_max: freshHi,
      pair_n: pairCount, chemical_n: Number(cv.training_chemical_records) });
  }
  return { used, rows, bounds };
}

export function predict(payload) {
  if (!object(payload)) throw new InputError("请求须提供鱼种和浓度");
  const fish = payload.fish;
  if (!catalog.fish.includes(fish)) throw new InputError("请选择目录中的养殖鱼种");
  const ids = catalog.chemicals.map(c => c.id);
  const water = concentrations(payload, "water", ids);
  const measured = concentrations(payload, "measured", ids);
  const { entered, active, assumed } = completeGroups(payload, water, measured);
  const body = number(has(payload, "body_weight_kg") ? payload.body_weight_kg : catalog.defaults.body_weight_kg,
    "体重", 1e-9, 1000, true);
  const intake = number(has(payload, "intake_g_day") ? payload.intake_g_day : catalog.defaults.intake_g_day,
    "日摄食量", 0, 10000);
  if (body === null || intake === null || (intake > 0 && intake < 1e-100)) {
    throw new InputError("请提供有效的体重和日摄食量");
  }
  const { options, settings } = optionsFor(payload);
  const selected = selectedAssessments(payload, active, entered);
  const { category, limits } = limitsFor(payload, fish);
  const curveFor = curveProvider(fish, settings);
  const { rows, used, bounds } = chemicalRows(fish, water, measured, active, body, intake, curveFor, assumed);
  const results = [], residue = [], warnings = [];
  const addWarning = (key, label, kind, weights, denominator) =>
    warnings.push(waterWarning(key, label, kind, weights, denominator, water, bounds, curveFor, entered));
  for (const ref of selected) {
    const { id, weights } = ref;
    const { members, mass, missing } = aggregate(weights, used);
    const edi = mass === null ? null : mass * intake / body;
    const dailyRef = id === "PFAS4" ? ref.value / 7 : ref.value;
    const hq = edi === null ? null : edi / dailyRef;
    const note = missing.length ? "缺少" + missing.join("、") + "的水浓度或实测肌肉浓度" : sourceNote(members, measured, used, assumed);
    results.push({ id, label: ref.label, members, reference: ref.value, unit: ref.unit, source: ref.source, url: ref.url, edi,
      weekly_intake: id === "PFAS4" && edi !== null ? edi * 7 : null, hq, level: level(hq), note, missing, scope: ref.scope });
    addWarning(id, ref.label, "health", weights, intake > 0 ? dailyRef * body / intake : null);
  }
  for (const id of [...PFAS, "SUM"]) {
    const members = id === "SUM" ? PFAS : [id];
    if (!members.some(c => active.has(c))) continue;
    const label = id === "SUM" ? "四种 PFAS 残留总和" : id + " 残留";
    const weights = unitWeights(members);
    const { mass, missing } = aggregate(weights, used);
    const ratio = missing.length ? null : mass / limits[id];
    const source = sourceNote(members, measured, used, assumed);
    const note = missing.length ? "缺少" + missing.join("、") + "的浓度" : source;
    residue.push({ id, label, limit: limits[id], concentration: mass, ratio, missing, level: level(ratio), source, note });
    addWarning(id, label, "residue", weights, limits[id]);
  }
  const messages = [];
  const scope = catalog.fish_details.find(f => f.fish === fish).scope_note;
  if (scope) messages.push(scope);
  if (active.has("NP")) messages.push("NP 按技术品支链混合物估计，理化性质采用训练模型填补。其健康参考值用于补充情景。");
  for (const id of ["DMP", "DEP"]) {
    if (entered.has(id) && !results.some(r => r.id === id)) messages.push("选择 " + id + " 单项参考值后可计算其危害商。");
  }
  if (rows.some(r => !r.zero_filled && r.predicted !== null)) messages.push("浓度预测对应鱼体湿重。应用于可食肌肉需假设组织具有代表性。");
  return { fish, body_weight_kg: body, intake_g_day: intake, rows, assessments: results, residue, warnings,
    messages, residue_category: category, options };
}
