"""Predict fish wet-weight concentration for a supported freshwater scenario."""
import argparse
from functools import lru_cache
import json
import math
from pathlib import Path

import numpy as np


HERE = Path(__file__).resolve().parent
# Limits define the site's accepted inputs. They do not describe training coverage.
OPTIONS = {
    "temperature_C": ("temperature-c", "水温（℃）", -5, 60),
    "pH": ("ph", "水体 pH", 0, 14),
    "DO_mg_L": ("do-mg-l", "溶解氧（mg/L）", 0, 80),
    "salinity_ppt": ("salinity-ppt", "盐度（‰）", 0, 70),
    "length_cm": ("length-cm", "鱼体长度（cm，须大于零）", 0, 1000),
    "weight_g": ("weight-g", "鱼体重量（g，须大于零）", 0, 2000000),
    "moisture_pct": ("moisture-pct", "鱼体含水率（%）", 0, 100),
    "lipid_pct": ("lipid-pct", "肌肉脂肪含量（湿重 %）", 0, 100),
    "protein_pct": ("protein-pct", "肌肉蛋白质含量（湿重 %）", 0, 100),
}


@lru_cache(maxsize=1)
def catalog():
    data = json.loads((HERE / "inputs.json").read_text(encoding="utf-8"))
    if data["features"] != ["log_water", *OPTIONS] or data["defaults"].keys() != OPTIONS.keys():
        raise ValueError("模型输入定义与程序版本不一致，请使用同一版本的 model 目录")
    return data


@lru_cache(maxsize=1)
def _forest():
    with np.load(HERE / "predictor.npz", allow_pickle=False) as data:
        return {k: data[k] for k in ("feature", "threshold", "value", "left", "right", "roots")}


def _number(raw, label):
    if isinstance(raw, (bool, np.bool_)) or not isinstance(raw, (int, float, np.integer, np.floating, str)):
        raise ValueError(f"{label}须为有限数值")
    try:
        value = float(raw)
    except (ValueError, TypeError, OverflowError):
        raise ValueError(f"{label}须为有限数值") from None
    if not math.isfinite(value):
        raise ValueError(f"{label}须为有限数值")
    return value


def _features(catalog_data, water, options):
    values = dict(catalog_data["defaults"])
    for name, raw in options.items():
        if name not in OPTIONS:
            raise ValueError(f"未知选填参数 {name}")
        if raw is None or (isinstance(raw, str) and not raw.strip()):
            continue
        _, label, lo, hi = OPTIONS[name]
        value = _number(raw, label)
        if value < lo or value > hi or (name in {"length_cm", "weight_g"} and value == 0):
            raise ValueError(f"{label}超出允许范围 {lo}–{hi}")
        values[name] = value
    values["log_water"] = np.log10(water) if water > 0 else 0.0
    return np.array([values[k] for k in catalog_data["features"]], dtype=np.float32)


def predict(fish, chemical, water_ng_l, **options):
    """Estimate BAF and fish concentration. Supply composition as g/100 g wet tissue."""
    data = catalog()
    if fish not in data["fish"] or chemical not in data["chemicals"]:
        raise ValueError("鱼种或物质不在模型目录中，可用 list 命令查看")
    water = _number(water_ng_l, "水体浓度")
    if water < 0 or water > 1e12 or 0 < water < 1e-100:
        raise ValueError("水体浓度须为 0，或处于 1e-100 至 1e12 ng/L 之间")
    fixed = _features(data, water, options)
    out = dict(fish=fish, chemical=chemical, water_ng_l=water, log10_baf=None,
               baf_l_kg=None, fish_ng_g_ww=0.0)
    if water == 0:
        return out
    forest = _forest()
    i = data["fish"].index(fish)
    j = data["chemicals"].index(chemical)
    current = forest["roots"][i, j].copy()
    while True:
        split = forest["feature"][current]
        active = split >= 0
        if not active.any():
            break
        nodes = current[active]
        # sklearn routes float32 feature values against float64 trained thresholds.
        go_left = fixed[split[active]].astype(np.float64) <= forest["threshold"][nodes]
        current[active] = np.where(go_left, forest["left"][nodes], forest["right"][nodes])
    log_baf = float(np.mean(forest["value"][current]))
    baf = 10.0 ** log_baf
    out.update(log10_baf=log_baf, baf_l_kg=baf, fish_ng_g_ww=baf * water / 1000)
    return out


def main():
    parser = argparse.ArgumentParser(description="养殖鱼水体—鱼体湿重浓度预测")
    tasks = parser.add_subparsers(dest="command", required=True)
    tasks.add_parser("list", help="列出支持的鱼种和污染物")
    run = tasks.add_parser("predict", help="对用户提供的水体浓度求值")
    run.add_argument("--fish", required=True, help="目录中的中文鱼种名称")
    run.add_argument("--chemical", required=True, help="目录中的物质代号")
    run.add_argument("--water-ng-l", required=True, type=float, help="水体浓度（ng/L）")
    for key, (flag, label, _, _) in OPTIONS.items():
        run.add_argument("--" + flag, dest=key, type=float, help=label.replace("%", "%%"))
    args = parser.parse_args()
    if args.command == "list":
        result = {key: catalog()[key] for key in ["fish", "chemicals"]}
    else:
        try:
            result = predict(args.fish, args.chemical, args.water_ng_l,
                             **{key: getattr(args, key) for key in OPTIONS})
        except ValueError as exc:
            parser.error(str(exc))
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
