/* Server-side CSV counterpart of results_csv.py. Its result is sent as an attachment. */
const sections = [
  ["逐物质预测", "rows", [
    ["id", "物质"], ["name", "中文名"], ["group", "类别"], ["water", "水体浓度（ng/L）"],
    ["baf", "预测 BAF（L/kg）"], ["predicted", "预测鱼体湿重浓度（ng/g）"],
    ["measured", "实测肌肉湿重浓度（ng/g）"], ["used", "用于膳食评价的浓度（ng/g）"],
    ["source", "浓度来源"], ["edi", "估算每日摄入量 EDI（ng/kg 体重/天）"],
    ["pair_n", "同鱼同物质训练记录数"], ["chemical_n", "该物质训练记录数"],
    ["training_min", "训练水浓度下界（ng/L）"], ["training_max", "训练水浓度上界（ng/L）"],
    ["freshwater_min", "淡水训练下界（ng/L）"], ["freshwater_max", "淡水训练上界（ng/L）"],
    ["coverage", "模型适用范围"],
  ]],
  ["膳食风险", "assessments", [
    ["label", "评价对象"], ["members", "已填物质"], ["edi", "估算每日摄入量 EDI 或当量（ng/kg 体重/天）"],
    ["weekly_intake", "四种 PFAS 合计周摄入量（ng/kg 体重/周）"],
    ["source", "健康参考依据"], ["url", "参考来源链接"],
    ["reference", "摄入参考值"], ["unit", "参考值单位"], ["hq", "危害商（HQ）"], ["level", "结果"],
    ["missing", "缺少的物质"], ["scope", "评价范围"], ["note", "说明"],
  ]],
  ["水体风险预警", "warnings", [
    ["label", "评价对象"], ["kind", "评价类型"], ["members", "已填物质"],
    ["water_total", "输入水浓度（ng/L）"], ["threshold_01", "0.1 提前预警线（达到参考值的 10%，ng/L）"],
    ["threshold_1", "1.0 筛查线（达到参考值的 100%，ng/L）"], ["ratio", "预测值 ÷ 参考值"],
    ["level", "预警状态"],
  ]],
  ["PFAS 残留筛查", "residue", [
    ["label", "评价对象"], ["limit", "参照限量（μg/kg 湿重）"],
    ["concentration", "用于筛查的浓度（ng/g 湿重）"], ["ratio", "限量占比"],
    ["level", "结果"], ["missing", "缺少的物质"], ["note", "范围与解释"],
  ]],
];

function escapeCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  let text = Array.isArray(value) ? value.join("、") : String(value);
  if (/^[\t\r\n]|^\s*[=+@-]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

/** Call after successful validation and prediction for this exact payload. */
export function makeCsv(payload, result) {
  const entered = new Set(result.rows.filter(row => !row.zero_filled).map(row => row.id));
  const includesInput = row => row.members.some(id => entered.has(id));
  const reported = {
    rows: result.rows.filter(row => entered.has(row.id)),
    assessments: result.assessments.filter(includesInput),
    warnings: result.warnings.filter(includesInput),
    residue: result.residue.filter(row => row.id === "SUM" || entered.has(row.id)),
  };
  const settingKeys = {
    references: new Set(reported.assessments.map(row => row.id)),
    residue_limits: new Set(reported.residue.map(row => row.id)),
  };
  const lines = [];
  const write = (...fields) => lines.push(fields.map(escapeCell).join(","));
  write("养殖鱼新污染物风险预警", "计算结果");
  write("鱼种", result.fish, "体重（kg）", result.body_weight_kg, "鱼类摄入量（g/天）", result.intake_g_day);
  if (reported.residue.length) write("PFAS 残留限量类别", result.residue_category, "单位", "μg/kg 可食肌肉湿重");
  const settings = [
    ["environment", "环境参数"], ["traits", "鱼体参数"],
    ["references", "自定义摄入参考值"], ["residue_limits", "自定义残留限量"],
  ];
  for (const [key, label] of settings) {
    for (const [name, value] of Object.entries(payload[key] || {})) {
      if (settingKeys[key] && !settingKeys[key].has(name)) continue;
      if (value !== null && value !== undefined && String(value).trim() !== "") {
        write(label, name, Number(value));
      }
    }
  }
  for (const [label, key, columns] of sections) {
    if (!reported[key].length) continue;
    write();
    write(label);
    write(...columns.map(([, title]) => title));
    for (const row of reported[key]) {
      write(...columns.map(([field]) => {
        if (field === "members") return row.members.filter(id => entered.has(id));
        if (field === "ratio" && Number.isFinite(row.ratio)) {
          return Number((row.ratio * 100).toPrecision(14)) + "%";
        }
        return row[field];
      }));
    }
  }
  write();
  for (const row of reported.warnings) {
    if (row.extrapolated?.length) write("说明", row.label, row.note);
  }
  for (const message of result.messages) write("说明", message);
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
