"use strict";

const catalog = JSON.parse(document.getElementById("site-catalog").textContent);
const byId = id => document.getElementById(id);
const form = byId("predict-form");
const groupSelect = byId("chemical-group");
const fishSelect = byId("fish");
const compositionExamples = { lipid_pct: 4, protein_pct: 18 };
const traitPresets = { ...catalog.trait_defaults, ...compositionExamples };
const autofilledTraits = new Set();
const residueConfig = catalog.residue_config;
const residueKeys = [...(catalog.references.PFAS4?.members || []), "SUM"];
const referenceFields = new Map();
const residueFields = new Map();
const groupNames = { PFAS: "全氟和多氟烷基物质", PAEs: "邻苯二甲酸酯", OPEs: "有机磷酸酯", 双酚: "双酚类", 烷基酚: "烷基酚类" };
let lastPayload = null;

function node(tag, value, className) {
  const element = document.createElement(tag);
  if (value !== undefined && value !== null) element.textContent = String(value);
  if (className) element.className = className;
  return element;
}

function formatNumber(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value === 0) return "0";
  if (Math.abs(value) < 0.001 || Math.abs(value) >= 1e7) return value.toExponential(3);
  return value.toLocaleString("zh-CN", { maximumSignificantDigits: 5, useGrouping: false });
}

function buildTable(container, headers, records, emptyMessage) {
  container.replaceChildren();
  if (!records.length) {
    container.append(node("p", emptyMessage, "result-note"));
    return;
  }
  const wrapper = node("div", null, "result-table-wrap");
  const table = node("table");
  const head = table.createTHead().insertRow();
  for (const header of headers) {
    const cell = node("th", header);
    cell.scope = "col";
    head.append(cell);
  }
  const body = table.createTBody();
  for (const values of records) {
    const row = body.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value ?? "—";
    }
  }
  wrapper.append(table);
  container.append(wrapper);
}

function sourceLink(label, url) {
  if (!url || !/^https?:\/\//i.test(url)) return node("span", label);
  const link = node("a", label);
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function positiveField(key, text, unit) {
  const container = node("div", null, "field");
  const label = node("label", text + " ");
  const input = node("input");
  label.htmlFor = key;
  label.append(node("span", unit, "unit"));
  input.id = key;
  input.type = "number";
  input.step = "any";
  input.min = "0";
  container.append(label, input);
  return {container, input};
}

function visibleChemicals() {
  return catalog.chemicals.filter(chem => groupSelect.value === "all" || chem.group === groupSelect.value);
}

function setupForm() {
  for (const group of new Set(catalog.chemicals.map(item => item.group))) {
    const members = catalog.chemicals.filter(item => item.group === group).map(item => item.id);
    const label = groupNames[group] || group;
    groupSelect.add(new Option(label + "（" + members.join("、") + "）", group));
  }
  groupSelect.add(new Option("全部污染物（跨组录入）", "all"));
  const list = byId("reference-sources");
  for (const [id, ref] of Object.entries(catalog.references)) {
    const field = positiveField("ref-" + id, ref.label + "参考值", ref.unit);
    field.input.defaultValue = String(ref.value);
    field.input.placeholder = "默认 " + ref.value;
    field.container.append(node("div", ref.source, "reference-note"));
    byId("reference-inputs").append(field.container);
    referenceFields.set(id, field);
    const li = node("li");
    li.append(sourceLink(ref.label + " · " + ref.source, ref.url));
    if (ref.scope) li.append(document.createTextNode("　" + ref.scope));
    list.append(li);
  }
  const regulation = node("li");
  regulation.append(sourceLink(residueConfig.source_title, residueConfig.source_url));
  regulation.append(document.createTextNode("　" + residueConfig.reference_version));
  list.append(regulation);

  for (const key of residueKeys) {
    const field = positiveField("residue-" + key, (key === "SUM" ? "PFAS4 总和" : key) + "限量", "μg/kg 湿重");
    byId("residue-limits").append(field.container);
    residueFields.set(key, field);
  }
  for (const id of Object.keys(traitPresets)) {
    byId("param-" + id).addEventListener("input", () => {
      autofilledTraits.delete(id);
      const example = byId("example-" + id);
      if (example) example.hidden = true;
    });
  }
  fishSelect.addEventListener("change", () => {
    refreshFish();
    refreshResidue();
  });
  groupSelect.addEventListener("change", () => refreshGroup(false));
  refreshGroup(true);
  refreshFish();
}

function refreshGroup(resetLimits) {
  const visible = new Set(visibleChemicals().map(chem => chem.id));
  for (const row of document.querySelectorAll(".compound-row")) {
    row.hidden = !visible.has(row.dataset.id);
    row.querySelectorAll("input").forEach(input => { input.disabled = row.hidden; });
  }
  for (const [id, field] of referenceFields) {
    const active = catalog.references[id].members.some(id => visible.has(id));
    field.container.hidden = !active;
    field.input.disabled = !active;
  }
  const isPfas = residueKeys.some(id => visible.has(id));
  byId("residue-inputs").hidden = !isPfas;
  for (const field of residueFields.values()) field.input.disabled = !isPfas;
  byId("reference-note").textContent = visible.has("DMP") || visible.has("DEP")
    ? "本项目对 DMP 和 DEP 报告浓度及摄入量。DBP 与 DEHP 按 DEHP 当量合并筛查。"
    : isPfas ? "PFAS4 组参考值按周给出，四项摄入量齐全时计算组危害商。" : "";
  if (resetLimits) refreshResidue();
}

function refreshFish() {
  const selected = Boolean(fishSelect.value);
  byId("fish-note").hidden = !selected;
  autofilledTraits.clear();
  for (const [id, value] of Object.entries(traitPresets)) {
    byId("param-" + id).value = selected ? String(value) : "";
    if (selected) autofilledTraits.add(id);
    const example = byId("example-" + id);
    if (example) example.hidden = !selected;
  }
}

function refreshResidue() {
  const id = residueConfig.fish_categories[fishSelect.value];
  const category = residueConfig.categories[id];
  byId("residue-category").textContent = category?.label || (fishSelect.value ? "尚无对应类别" : "请选择鱼种");
  const note = category
    ? [residueConfig.fish_notes?.[fishSelect.value], residueConfig.reference_version, "可在下方修改单项或总和限量。"].filter(Boolean).join("　")
    : fishSelect.value ? "该鱼种暂无自动匹配的法规类别。" : "选择鱼种后载入该类别的默认残留限量。";
  byId("residue-category-note").textContent = note;
  for (const [key, field] of residueFields) {
    const limit = category?.limits?.[key];
    field.input.defaultValue = limit === undefined ? "" : String(limit);
    field.input.value = field.input.defaultValue;
    field.input.placeholder = "可填自定义限量";
  }
}

function readNumber(input, label, positive = false) {
  if (input.validity.badInput) throw new Error(label + "须填写有效数字。");
  if (input.value.trim() === "") return null;
  const value = input.valueAsNumber;
  if (!Number.isFinite(value) || (positive && value <= 0) || !input.validity.valid) {
    input.focus();
    throw new Error("请检查" + label + (positive ? "，数值须大于零。" : "的取值范围。"));
  }
  return value;
}

function buildPayload() {
  if (!byId("show-warning").checked && !byId("show-prediction").checked) {
    throw new Error("请选择风险预警或风险预测，至少显示一项。");
  }
  const data = {
    fish: fishSelect.value, water: {}, measured: {}, environment: {}, traits: {},
    body_weight_kg: readNumber(byId("body-weight"), "体重", true),
    intake_g_day: readNumber(byId("intake"), "每日摄入量"),
    references: {}, residue_limits: {},
  };
  for (const chem of visibleChemicals()) {
    for (const kind of ["water", "measured"]) {
      const value = readNumber(byId(kind + "-" + chem.id), chem.id);
      if (value !== null) data[kind][chem.id] = value;
    }
  }
  const entered = new Set([...Object.keys(data.water), ...Object.keys(data.measured)]);
  if (!entered.size) throw new Error("请至少填写一种污染物的水体浓度或实测肌肉浓度。");
  for (const item of catalog.optional_inputs) {
    const value = readNumber(byId("param-" + item.id), item.label);
    // Use the model's default path and keep untouched examples out of sample records.
    if (autofilledTraits.has(item.id) && value === traitPresets[item.id]) continue;
    if (value !== null) data[item.section][item.id] = value;
  }
  for (const [id, field] of referenceFields) {
    if (!catalog.references[id].members.some(id => entered.has(id))) continue;
    const value = readNumber(field.input, catalog.references[id].label + "参考值", true);
    if (value !== null && value !== catalog.references[id].value) data.references[id] = value;
  }
  if (catalog.references.PFAS4?.members.some(id => entered.has(id))) {
    data.residue_category = "auto";
    for (const [id, field] of residueFields) {
      const value = readNumber(field.input, id + "残留限量", true);
      if (value !== null && (field.input.defaultValue === "" || value !== Number(field.input.defaultValue))) {
        data.residue_limits[id] = value;
      }
    }
  }
  return data;
}

function levelBadge(level, ratio) {
  let style = "tag-neutral";
  if (Number.isFinite(ratio)) style = ratio > 1 ? "exceeds" : ratio > 0.1 ? "attention" : "lower";
  return node("span", level || "待补数据", "tag " + style);
}

function interval(start, stop) {
  if (!Number.isFinite(start) || !Number.isFinite(stop)) return "—";
  return formatNumber(start) + " 至 " + formatNumber(stop);
}

function detailText(row) {
  return [row.note, row.scope].filter(Boolean).join("　") || "—";
}

function renderResults(result, payload) {
  const waterWarnings = result.warnings;
  byId("result-context").textContent = result.fish + " · " + result.rows.length + " 种物质 · 体重 " +
    formatNumber(result.body_weight_kg) + " kg · 每日食用 " + formatNumber(result.intake_g_day) + " g";
  byId("warning-block").hidden = !byId("show-warning").checked;
  byId("prediction-block").hidden = !byId("show-prediction").checked;
  const noPairs = result.rows.filter(row => row.pair_n === 0).map(row => row.id);
  const outside = result.rows.filter(row => row.water > 0 &&
    (row.water < row.freshwater_min || row.water > row.freshwater_max)).map(row => row.id);
  const notes = [];
  if (noPairs.length) notes.push(result.fish + "与 " + noPairs.join("、") + " 的组合没有直接训练记录。使用这些组合的模型浓度或水体阈值时，按外推结果解释。");
  if (outside.length) notes.push(outside.join("、") + " 的输入水浓度超出该物质的淡水训练范围。");
  byId("scope-list").replaceChildren(...notes.map(note => node("li", note)));
  byId("model-scope").hidden = !notes.length;
  buildTable(byId("water-warning"),
    ["评价对象", "输入水浓度¹（ng/L）", "0.1 线（ng/L）", "1.0 线（ng/L）", "模型估计占比", "预警状态", "反推区间（ng/L）及说明"],
    waterWarnings.map(row => [row.kind === "residue" ? row.label : row.label + " · 膳食", formatNumber(row.water_total),
      formatNumber(row.threshold_01), formatNumber(row.threshold_1), formatNumber(row.ratio), levelBadge(row.level, row.ratio),
      [interval(row.lower, row.upper), row.note].filter(Boolean).join("　")]),
    "本次录入的物质没有适用的水体预警项目。");
  if (waterWarnings.length) byId("water-warning").append(node("p",
    "¹ 单项显示该物质浓度，组合显示成员水浓度合计。0.1 为项目提前预警线，1.0 对应筛查参考值。", "result-note"));

  buildTable(byId("concentration-output"),
    ["物质", "水体（ng/L）", "预测鱼体（ng/g 湿重）", "实测肌肉（ng/g 湿重）", "评价所用（ng/g）", "浓度来源", "EDI［ng/(kg 体重·日)］"],
    result.rows.map(row => [row.id, formatNumber(row.water), formatNumber(row.predicted), formatNumber(row.measured), formatNumber(row.used),
      node("span", row.source, "tag " + (row.measured != null ? "tag-measured" : "tag-model")), formatNumber(row.edi)]),
    "暂无可报告的浓度。");
  buildTable(byId("assessment-output"),
    ["评价对象", "每日摄入量¹", "参考值及单位", "HQ", "筛查结果", "说明"],
    result.assessments.map(row => [row.label, formatNumber(row.edi),
      formatNumber(row.reference) + " " + row.unit + (idWasOverridden(payload.references, row.id) ? "（自定义）" : ""),
      formatNumber(row.hq), levelBadge(row.level, row.hq), detailText(row)]),
    "所选物质尚无本项目采用的健康参考值，浓度和摄入量见上表。");
  if (result.assessments.length) byId("assessment-output").append(node("p",
    "¹ 摄入量以 ng/(kg 体重·日) 表示。DBP 与 DEHP 以 DEHP 当量计，PFAS4 按周参考值折算后计算 HQ。", "result-note"));

  byId("residue-results").hidden = !result.residue.length;
  if (result.residue.length) {
    buildTable(byId("residue-output"), ["物质", "肌肉浓度（μg/kg 湿重）", "残留限量（μg/kg 湿重）", "限量占比", "筛查结果", "待补组分"],
      result.residue.map(row => [row.label, formatNumber(row.concentration), formatNumber(row.limit) +
        (idWasOverridden(payload.residue_limits, row.id) ? "（自定义）" : ""), formatNumber(row.ratio),
        levelBadge(row.level, row.ratio), row.missing?.length ? row.missing.join("、") : "—"]), "");
    const cfg = residueConfig.categories[result.residue_category];
    byId("residue-output").append(node("p", [cfg?.label, residueConfig.reference_version, residueConfig.scope].filter(Boolean).join("　"), "result-note"));
  }
  buildTable(byId("coverage-output"),
    ["物质", "BAF（L/kg）", "全部训练水浓度（ng/L）", "淡水训练水浓度（ng/L）", "该物质训练记录", "该鱼种 × 物质训练记录", "适用范围"],
    result.rows.map(row => [row.id, formatNumber(row.baf), interval(row.training_min, row.training_max),
      interval(row.freshwater_min, row.freshwater_max), formatNumber(row.chemical_n), formatNumber(row.pair_n), row.coverage]), "");
  byId("message-list").replaceChildren(...result.messages.map(message => node("li", message)));
  byId("result-notes").hidden = !result.messages.length;
}

function idWasOverridden(mapping, id) {
  return Object.prototype.hasOwnProperty.call(mapping, id);
}

function showError(id, message = "") {
  const box = byId(id);
  box.textContent = message;
  box.classList.toggle("visible", Boolean(message));
}

function setResultView(active) {
  byId("input-view").hidden = active;
  byId("result-view").hidden = !active;
  showError("export-error");
  if (active) byId("result-title").focus();
  else groupSelect.focus();
  window.scrollTo(0, 0);
}

async function requestData(url, payload) {
  const response = await fetch(url, {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw new Error(details.error || "请求未完成，请检查输入或稍后重试。");
  }
  return response;
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  const button = byId("submit-button");
  if (button.disabled) return;
  showError("form-error");
  try {
    const payload = buildPayload();
    button.disabled = true;
    button.textContent = "正在计算…";
    const response = await requestData("/api/predict", payload);
    const result = await response.json();
    renderResults(result, payload);
    lastPayload = payload;
    setResultView(true);
  } catch (error) {
    showError("form-error", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "开始预测";
  }
});

byId("edit-button").addEventListener("click", () => setResultView(false));
byId("reset-button").addEventListener("click", () => {
  form.reset();
  groupSelect.selectedIndex = 0;
  lastPayload = null;
  refreshGroup(true);
  refreshFish();
  showError("form-error");
  groupSelect.focus();
});
byId("download-button").addEventListener("click", async () => {
  if (!lastPayload) return;
  const button = byId("download-button");
  button.disabled = true;
  showError("export-error");
  try {
    const response = await requestData("/api/export", lastPayload);
    const url = URL.createObjectURL(await response.blob());
    const link = node("a");
    link.href = url;
    link.download = lastPayload.fish + "_养殖鱼风险分析.csv";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch (error) {
    showError("export-error", error.message);
  } finally {
    button.disabled = false;
  }
});
setupForm();
