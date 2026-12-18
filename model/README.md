# 养殖淡水鱼浓度预测模型

输入养殖鱼种、污染物和水体浓度，可在本地估计生物累积因子（BAF）与鱼体湿重浓度。公开模型保留了网站随机森林在 20 类养殖鱼和 13 种污染物上的预测分支。水环境和鱼体参数共九项，均可选填。脂肪和蛋白质可单独输入，也可以同时输入。

## 运行

以下命令在仓库根目录执行。使用 Python 3 和 NumPy。

```sh
python -m pip install numpy
python model/predict.py list
python model/predict.py predict --fish 草鱼 --chemical BPA --water-ng-l 15
```

命令中的数值仅用于示范。水体浓度以 ng/L 计。若肌肉每 100 g 湿重含脂肪 2.5 g、蛋白质 18 g，分别输入 2.5 和 18。

```sh
python model/predict.py predict --fish 草鱼 --chemical BPA --water-ng-l 15 --temperature-c 22 --ph 7.3 --length-cm 35 --lipid-pct 2.5 --protein-pct 18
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
| `--lipid-pct` | 肌肉脂肪含量，g/100 g 湿重 |
| `--protein-pct` | 肌肉蛋白质含量，g/100 g 湿重 |

未提供的选填参数各自采用 `inputs.json` 中的模型预设值。含水率、脂肪和蛋白质各自允许输入 0 至 100。若三项来自同一样品且合计超过 100%，请核对单位、干湿重和测定方法。缺测时省略相应参数，输入 0 会按零值参与预测。

水体浓度为必填项。对于未检出或低于定量限的观察值，应先依据研究设计确定处理方式，并保留处理记录。

## 输出与解释

`log10_baf` 是以 10 为底的 BAF 对数，`baf_l_kg` 的单位为 L/kg。程序按下式将预测 BAF 换算为湿重浓度。

```text
fish_ng_g_ww = baf_l_kg × water_ng_l / 1000
```

`fish_ng_g_ww` 的单位为 ng/g 湿重。明确录入零水浓度时，程序返回零水情景下的鱼体浓度 0，两个 BAF 字段均为 `null`。水体浓度缺失、为负或超出计算范围，或鱼种及物质不在目录内时，程序会报告输入错误。

## 研究用途与局限

本版随机森林用修订后的样本重新训练。脂肪和蛋白质以样品组均值参与建模。部分脂肪含量根据同组含水率从干重换算至湿重，属于估算值。蛋白质资料仅来自一项研究，跨研究适用性仍待检验。随机森林按阈值分支，小幅调整输入可能得到相同预测。预测差异不能说明营养成分对污染物累积的因果作用。

训练资料包含不同组织类型。将结果用于可食肌肉暴露评估时，需考虑组织代表性和具体鱼种、物质的数据覆盖。NP 采用技术品支链混合物情景。本工具提供单物质浓度预测，膳食风险评价另需摄食量、体重和适用的健康参考值。

## 文件结构

- `predictor.npz` 保存六个数值数组，可通过 `numpy.load(..., allow_pickle=False)` 读取。`roots[鱼种序号, 物质序号, 树序号]` 为每棵树的入口。`feature` 和 `threshold` 指定分裂变量与阈值，`left`、`right` 给出子节点编号。`feature` 为 −1 时读取 `value` 中的叶预测值。各树共享相同的子树，按所有树的叶值平均得到预测结果。
- `inputs.json` 给出鱼种、物质与输入变量的顺序，以及九个可选变量的共用默认值。水浓度转换为 `log_water = log10(water_ng_l)`。
- `predict.py` 提供命令行及 Python 函数。可导入 `predict(fish, chemical, water_ng_l, **options)`，可选参数名见 `inputs.json` 的 `defaults`，例如 `lipid_pct` 和 `protein_pct`。
