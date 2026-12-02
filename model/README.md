# 养殖淡水鱼浓度预测模型

输入养殖鱼种、污染物和水体浓度，可在本地估计生物累积因子（BAF）与鱼体湿重浓度。公开模型保留了网站所用随机森林在 20 种鱼、13 种物质上的预测分支，支持修改水体和鱼体的七项参数。

## 运行

以下命令在仓库根目录执行。使用 Python 3 和 NumPy。

```sh
python -m pip install numpy
python model/predict.py list
python model/predict.py predict --fish 草鱼 --chemical BPA --water-ng-l 15
```

示例中的 15 ng/L 为演示输入，可替换为待评估水样的浓度。有现场测量值时，可一并给出。

```sh
python model/predict.py predict --fish 草鱼 --chemical BPA --water-ng-l 15 --temperature-c 22 --ph 7.3 --length-cm 35
```

| 可选参数 | 含义与单位 |
| --- | --- |
| `--temperature-c` | 水温，℃ |
| `--ph` | 水体 pH |
| `--do-mg-l` | 溶解氧，mg/L |
| `--salinity-ppt` | 盐度，‰ |
| `--length-cm` | 鱼体长度，cm |
| `--weight-g` | 鱼体重量，g |
| `--moisture-pct` | 鱼体含水率，% |

未提供的可选参数采用模型共用的填补值。水体浓度为必填项。对于未检出或低于定量限的观察值，应先依据研究设计确定处理方式，并保留处理记录。

## 输出与解释

`log10_baf` 是以 10 为底的 BAF 对数，`baf_l_kg` 的单位为 L/kg。程序按下式将预测 BAF 换算为湿重浓度。

```text
fish_ng_g_ww = baf_l_kg × water_ng_l / 1000
```

`fish_ng_g_ww` 的单位为 ng/g 湿重。明确录入零水浓度时，程序返回零水情景下的鱼体浓度 0，两个 BAF 字段均为 `null`。缺少水体浓度、输入负值或使用目录外鱼种及物质时，程序报告输入错误。

模型估计鱼体湿重浓度，训练资料包含不同组织类型。将结果用于可食肌肉暴露评估时，需考虑组织代表性和具体鱼种、物质的数据覆盖。NP 采用技术品支链混合物情景。本工具提供单物质浓度预测，膳食风险评价另需摄食量、体重和适用的健康参考值。

## 文件结构

- `predictor.npz` 保存六个数值数组，可通过 `numpy.load(..., allow_pickle=False)` 读取。`roots[鱼种序号, 物质序号, 树序号]` 为每棵树的入口。`feature` 和 `threshold` 指定分裂变量与阈值，`left`、`right` 给出子节点编号。`feature` 为 −1 时读取 `value` 中的叶预测值。各树共享相同的子树，按所有树的叶值平均得到预测结果。
- `inputs.json` 给出鱼种、物质与输入变量的顺序，以及七个可选变量的共用默认值。水浓度转换为 `log_water = log10(water_ng_l)`。
- `predict.py` 提供命令行及 Python 函数。可导入 `predict(fish, chemical, water_ng_l, **options)`，可选参数名见 `inputs.json` 的 `features`。
