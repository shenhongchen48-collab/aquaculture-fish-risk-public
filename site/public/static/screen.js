"use strict";

const catalog = JSON.parse(document.getElementById("site-catalog").textContent);
const byId = id => document.getElementById(id);
const form = byId("predict-form");
const groupSelect = byId("chemical-group");
const fishSelect = byId("fish");
const inputOptions = JSON.parse(byId("input-options").textContent);
const residueSelect = byId("residue-standard");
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

function formatHQ(value) {
  const text = formatNumber(value);
  // Keep a rounded display on the same side of each cutoff as the screening result.
  if ((text === "0.1" || text === "1") && value !== Number(text)) {
    return (value > Number(text) ? ">" : "<") + text;
  }
  return text;
}

function formatPercent(ratio) {
  if (!Number.isFinite(ratio)) return "—";
  const percent = ratio * 100;
  if (percent > 0 && percent < 0.01) return "<0.01%";
  const rounded = Number(percent.toFixed(2));
  // Do not round a value across a warning boundary in the displayed percentage.
  if ((rounded === 10 || rounded === 100) && ratio !== rounded / 100) {
    return (ratio > rounded / 100 ? ">" : "<") + rounded + "%";
  }
  return rounded + "%";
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
      if (["water-warning", "concentration-output", "assessment-output"].includes(container.id)) {
        cell.dataset.label = headers[cell.cellIndex];
      }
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
  return catalog.chemicals.filter(chem => chem.group === groupSelect.value);
}

function addStandards(select, standards) {
  standards.forEach((standard, index) => select.add(new Option(standard.name, String(index))));
  select.add(new Option("自定义", "custom"));
}

function addReference(id, ref) {
  const choices = [{ name: ref.source, value: ref.value, url: ref.url, hint: ref.hint }, ...ref.alternatives];
  const row = node("div", null, "reference-row");
  const selector = node("div", null, "field");
  const family = { PFAS4: "PFAS", DBP_DEHP: "邻苯二甲酸酯" }[id];
  const label = node("label", (family || ref.label) + " · 参考标准");
  const select = node("select");
  select.id = "standard-" + id;
  label.htmlFor = select.id;
  const groups = new Map();
  for (const [index, choice] of choices.entries()) {
    const option = new Option((choice.target ? choice.target + " · " : "") + choice.name, String(index));
    if (!choice.target) {
      select.add(option);
      continue;
    }
    if (!groups.has(choice.target)) {
      const group = node("optgroup");
      group.label = choice.target + " 单项评价";
      groups.set(choice.target, group);
      select.append(group);
    }
    groups.get(choice.target).append(option);
  }
  // Keep each custom action directly below the presets for that same assessment.
  const customChoices = new Map([["custom", { custom: true }]]);
  const groupCustom = new Option(family ? ref.label + " · 自定义" : "自定义", "custom");
  select.insertBefore(groupCustom, select.querySelector("optgroup"));
  for (const [target, group] of groups) {
    const key = "custom-" + target;
    customChoices.set(key, { custom: true, target });
    group.append(new Option(target + " · 自定义", key));
  }
  selector.append(label, select);
  const {container, input} = positiveField("ref-" + id, "参考值", ref.unit);
  const unit = container.querySelector(".unit");
  const note = node("p", null, "input-note");
  note.setAttribute("aria-live", "polite");
  row.append(selector, container, note);
  byId("reference-inputs").append(row);
  const selected = () => customChoices.get(select.value) || choices[select.value];
  function refresh() {
    const choice = selected();
    const subject = choice?.target || ref.label;
    unit.textContent = choice?.target ? "ng/kg 体重/天" : ref.unit;
    input.setAttribute("aria-label", subject + "参考值（" + unit.textContent + "）");
    input.readOnly = !choice.custom;
    if (!choice.custom) {
      input.value = String(choice.value);
      note.replaceChildren(sourceLink("参考依据", choice.url), "　" + choice.hint);
    } else {
      // Do not carry a single-compound daily dose into a group or weekly field.
      input.value = "";
      note.textContent = choice.target
        ? "请填写 " + subject + " 的单项日参考值。"
        : "请为" + subject + "填写大于零的参考值，单位为 " + ref.unit + "。";
    }
  }
  let manualSelection = false;
  select.addEventListener("change", () => {
    manualSelection = true;
    refresh();
  });
  if (id === "DBP_DEHP") {
    const dmpIndex = choices.findIndex(choice => choice.code === "dmp-epa15");
    // Follow the single-DMP scenario until the user chooses a standard explicitly.
    byId("chemical-inputs").addEventListener("input", event => {
      if (manualSelection || event.target.closest(".compound-row")?.dataset.group !== "PAEs") return;
      const filled = visibleChemicals().filter(({id}) =>
        byId("water-" + id).value !== "" || byId("measured-" + id).value !== "");
      const next = filled.length === 1 && filled[0].id === "DMP" ? String(dmpIndex) : "0";
      if (select.value !== next) {
        select.value = next;
        refresh();
      }
    });
  }
  function reset() {
    manualSelection = false;
    select.value = "0";
    refresh();
  }
  referenceFields.set(id, {container: row, select, input, reset, selected});
  for (const choice of choices) {
    const li = node("li");
    li.append(sourceLink((choice.target || ref.label) + " · " + choice.name, choice.url));
    byId("reference-sources").append(li);
  }
}

function setupForm() {
  for (const group of new Set(catalog.chemicals.map(item => item.group))) {
    const members = catalog.chemicals.filter(item => item.group === group).map(item => item.id);
    const label = groupNames[group] || group;
    groupSelect.add(new Option(label + "（" + members.join("、") + "）", group));
  }
  for (const [id, ref] of Object.entries(catalog.references)) addReference(id, ref);
  addStandards(residueSelect, inputOptions.residueStandards);
  for (const standard of inputOptions.residueStandards) {
    const li = node("li");
    li.append(sourceLink(standard.source, standard.url));
    byId("reference-sources").append(li);
  }
  for (const key of residueKeys) {
    const field = positiveField("residue-" + key, key === "SUM" ? "四项合计" : key, "μg/kg");
    byId("residue-limits").append(field.container);
    residueFields.set(key, field);
  }
  for (const [id, value] of Object.entries(inputOptions.environmentMedians)) {
    byId("param-" + id).defaultValue = String(value);
  }
  for (const id of compositionIds) {
    byId("param-" + id).addEventListener("input", checkComposition);
  }
  fishSelect.addEventListener("change", refreshFish);
  residueSelect.addEventListener("change", refreshResidue);
  groupSelect.addEventListener("change", refreshGroup);
  refreshForm();
}

function refreshForm() {
  for (const field of referenceFields.values()) field.reset();
  refreshFish();
  refreshGroup();
}

function refreshGroup() {
  const visible = new Set(visibleChemicals().map(chem => chem.id));
  for (const row of document.querySelectorAll(".compound-row")) {
    row.hidden = !visible.has(row.dataset.id);
    row.querySelectorAll("input").forEach(input => { input.disabled = row.hidden; });
  }
  for (const [id, field] of referenceFields) {
    const active = catalog.references[id].members.some(id => visible.has(id));
    field.container.hidden = !active;
    field.select.disabled = !active;
    field.input.disabled = !active;
  }
  const isPfas = residueKeys.some(id => visible.has(id));
  byId("residue-inputs").hidden = !isPfas;
  residueSelect.disabled = !isPfas;
  for (const field of residueFields.values()) field.input.disabled = !isPfas || !fishSelect.value;

}

const compositionIds = ["moisture_pct", "lipid_pct", "protein_pct"];

function checkComposition() {
  const values = compositionIds.map(id => byId("param-" + id).valueAsNumber);
  byId("composition-note").hidden = !(values.reduce((sum, v) => sum + v, 0) > 100.000001);
}

function refreshFish() {
  const example = inputOptions.fishExamples[fishSelect.value];
  for (const { id, section } of catalog.optional_inputs) {
    if (section === "traits") byId("param-" + id).value = example?.[id] ?? "";
  }
  checkComposition();
  refreshResidue();
}

function refreshResidue() {
  const category = residueConfig.categories[residueConfig.fish_categories[fishSelect.value]];
  const standard = inputOptions.residueStandards[residueSelect.value];
  const note = byId("residue-category-note");
  residueConfig.reference_version = standard?.source || "自定义肌肉残留限量";
  note.replaceChildren();
  if (standard) {
    note.append(sourceLink(standard.source, standard.url), "。按可食肌肉湿重计。");
  } else {
    note.append("按可食肌肉湿重填写限量。各项以所选鱼种的欧盟限量为初始值，可分别修改。");
  }
  if (!category) note.append("请选择鱼种后查看限量。");
  for (const [key, field] of residueFields) {
    field.input.value = category?.limits[key] ?? "";
    field.input.placeholder = "请先选择鱼种";
    field.input.disabled = !category || residueSelect.disabled;
    field.input.readOnly = Boolean(standard);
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
    throw new Error("请选择风险预警或风险评估，至少选择一项。");
  }
  const data = {
    fish: fishSelect.value, water: {}, measured: {}, environment: {}, traits: {},
    body_weight_kg: readNumber(byId("body-weight"), "体重", true),
    intake_g_day: readNumber(byId("intake"), "每日摄入量"),
    references: {}, reference_choices: {}, residue_limits: {},
  };
  for (const chem of visibleChemicals()) {
    for (const kind of ["water", "measured"]) {
      const value = readNumber(byId(kind + "-" + chem.id), chem.id);
      if (value !== null) data[kind][chem.id] = value;
    }
  }
  const entered = new Set([...Object.keys(data.water), ...Object.keys(data.measured)]);
  if (!entered.size) throw new Error("请至少填写一种污染物的水体浓度或实测肌肉浓度。");
  // A missing muscle measurement must never override a model prediction.
  data.zero_filled = [];
  for (const { id } of visibleChemicals()) {
    if (!entered.has(id)) {
      data.water[id] = 0;
      data.zero_filled.push(id);
    }
  }
  for (const item of catalog.optional_inputs) {
    const value = readNumber(byId("param-" + item.id), item.label);
    // Preserve the model's native precision when the displayed median is unchanged.
    if (value === inputOptions.environmentMedians[item.id]) continue;
    if (value !== null) data[item.section][item.id] = value;
  }
  for (const [id, field] of referenceFields) {
    if (field.select.disabled) continue;
    const chosen = field.selected();
    if (chosen.custom) {
      const subject = chosen.target || catalog.references[id].label;
      const value = readNumber(field.input, subject + "参考值", true);
      if (value === null) throw new Error("请填写" + subject + "参考值。");
      data.references[chosen.target || id] = value;
    } else if (chosen.code) {
      data.reference_choices[id] = chosen.code;
    }
  }
  if (!residueSelect.disabled) {
    data.residue_category = "auto";
    if (residueSelect.value === "custom") {
      for (const [id, field] of residueFields) {
        const label = (id === "SUM" ? "四项合计" : id) + "残留限量";
        const value = readNumber(field.input, label, true);
        if (value === null) throw new Error("请填写" + label + "。");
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

function renderResults(raw, payload) {
  // Filter only after prediction. A zero typed by the user is a reported value.
  const rows = raw.rows.filter(row => !row.zero_filled);
  const entered = new Set(rows.map(row => row.id));
  const includesInput = row => row.members.some(id => entered.has(id));
  const result = {
    ...raw, rows,
    assessments: raw.assessments.filter(includesInput),
    residue: raw.residue.filter(row => row.id === "SUM" || entered.has(row.id)),
  };
  const waterWarnings = raw.warnings.filter(includesInput);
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
  const basis = [];
  if (waterWarnings.some(row => row.kind === "health")) basis.push("膳食项比较预测摄入量与健康参考值");
  if (waterWarnings.some(row => row.kind === "residue")) basis.push("残留项比较预测肌肉浓度与残留限量");
  byId("warning-basis").textContent = basis.length ? basis.join("，") + "。100% 表示达到相应参考值。" : "";
  byId("warning-basis").hidden = !basis.length;
  buildTable(byId("water-warning"),
    ["评价对象", "输入水浓度\n（ng/L）", "0.1 提前预警线\n（ng/L）", "1.0 筛查线\n（ng/L）", "预测值 ÷ 参考值", "预警状态"],
    waterWarnings.map(row => [
      row.kind === "residue" ? row.label : row.label + " · 膳食",
      formatNumber(row.water_total), formatNumber(row.threshold_01), formatNumber(row.threshold_1),
      formatPercent(row.ratio), levelBadge(row.level, row.ratio),
    ]),
    "本次录入的物质没有适用的水体预警项目。");
  byId("warning-lines").hidden = !waterWarnings.length;
  const hints = [];
  if (waterWarnings.some(row => row.members.length > 1)) hints.push("组合按当前组分比例计算，表中显示水体总浓度。");
  if (waterWarnings.some(row => [row.water_total, row.threshold_01, row.threshold_1, row.ratio].some(v => v == null))) {
    hints.push("“—”表示当前条件下无法确定该值。");
  }
  byId("warning-footnote").textContent = hints.join("");
  byId("warning-footnote").hidden = !hints.length;

  buildTable(byId("concentration-output"),
    ["物质", "水体（ng/L）", "预测鱼体（ng/g 湿重）", "实测肌肉（ng/g 湿重）", "评价所用（ng/g）", "浓度来源", "EDI\n［ng/(kg 体重·日)］"],
    result.rows.map(row => [row.id, formatNumber(row.water), formatNumber(row.predicted), formatNumber(row.measured), formatNumber(row.used),
      node("span", row.source, "tag " + (row.measured != null ? "tag-measured" : "tag-model")), formatNumber(row.edi)]),
    "暂无可报告的浓度。");
  buildTable(byId("assessment-output"),
    ["评价对象", "EDI\n［ng/(kg 体重·日)］", "健康参考值及单位", "HQ", "筛查结果", "说明"],
    result.assessments.map(row => [row.label, formatNumber(row.edi),
      formatNumber(row.reference) + " " + row.unit + (row.source ? "（" + row.source + "）" : ""),
      formatHQ(row.hq), levelBadge(row.level, row.hq), detailText(row)]),
    "所选参考标准未覆盖已填写的物质。");
  byId("hq-guide").hidden = !result.assessments.length;
  const explanations = [];
  if (result.assessments.some(row => row.id === "PFAS4")) {
    explanations.push("四种 PFAS 合计按周评价，先将合计 EDI 乘以 7，再除以每周健康参考值。");
  }
  if (result.assessments.some(row => row.id === "DBP_DEHP")) {
    explanations.push("组合 EDI 按 DEHP 当量计算。");
  }
  byId("hq-basis").textContent = explanations.join("");

  byId("residue-results").hidden = !result.residue.length;
  byId("residue-output").replaceChildren();
  if (result.residue.length) {
    buildTable(byId("residue-output"), ["物质", "肌肉浓度（μg/kg 湿重）", "残留限量（μg/kg 湿重）", "限量占比", "筛查结果", "待补组分"],
      result.residue.map(row => [row.label, formatNumber(row.concentration), formatNumber(row.limit) +
        (idWasOverridden(payload.residue_limits, row.id) ? "（自定义）" : ""), formatPercent(row.ratio),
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
    form.inert = true;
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
    form.inert = false;
    button.disabled = false;
    button.textContent = "开始预测";
  }
});

byId("edit-button").addEventListener("click", () => setResultView(false));
byId("reset-button").addEventListener("click", () => {
  form.reset();
  groupSelect.selectedIndex = 0;
  lastPayload = null;
  refreshForm();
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
