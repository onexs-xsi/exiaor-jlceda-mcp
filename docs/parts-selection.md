# 按条件核对一批系统器件

`parts.select` 适合手里已有明确料号，需要把公差、工作范围、封装和偏好一起核对的场景。例如要找标称 10 kΩ 的电阻，允许实际值在 9.9 至 10.1 kΩ 之间。10 kΩ ±1% 刚好满足。10 kΩ ±5% 即使厂商符合偏好，仍会列为冲突。

先按[器件查找示例](parts-and-report.md)用 `parts.search` 取得候选，用 `parts.inspect` 核对器件、具体单元和实际属性键。按关键词筛一页用 `parts.search`，核对两个候选的端子明细用 `parts.compare`。本操作通过当前桌面编辑器读取系统库，可能联网。不会放置、换件或保存。

## 传入候选和条件

以下是 `eda_read` 的 `args` 内层示例。替换尖括号里的标识和料号，按实际库内容替换键名、封装名和厂商。`device_id` 必须是系统库器件 ID。若工程重名，另传 `editor.windows` 返回的 `window_id`。

```json
{
  "project": "<当前工程名>",
  "project_id": "<当前工程 UUID>",
  "candidates": [
    {"device_id": "<候选一系统库 UUID>", "expected_part": "<候选一 C 料号>"},
    {"device_id": "<候选二系统库 UUID>", "expected_part": "<候选二 C 料号>"}
  ],
  "requirements": [
    {"field": "spec", "key": "Value", "op": "within", "value": "9.9..10.1kΩ", "tolerance_key": "Tolerance"},
    {"field": "pads", "op": "eq", "value": "2"}
  ],
  "preferences": [
    {"field": "package", "op": "eq", "value": "R0603"},
    {"field": "manufacturer", "op": "eq", "value": "<优先厂商>"}
  ]
}
```

直接终端可用 `schema parts.select` 核对参数，把填好的 UTF-8 JSON 交给 `read parts.select --stdin`。一次明确选择 1～8 个不同的系统器件，`expected_part` 须为 C 加数字，小写 c 会转大写。多单元符号核对引脚时，在相应候选上加 `sub_part` 指定唯一单元名。至少指定一条必需条件。必需条件和可选偏好共用最多 12 条，不能重复相同规则。

| field | op 与字符串 value | 依据 |
| --- | --- | --- |
| `manufacturer`、`model`、`package` | `eq` 区分大小写 | 系统器件厂商、厂商型号、关联的同库封装名称。封装别名不自动换算。 |
| `pins`、`pads` | `eq`，正整数字符串，如 `"8"` | 所选符号单元或整个封装的几何条目数，包括重复编号。缺几何、空集合、单元不明、引用不符时证据不足。 |
| `spec` | `eq` 精确文本，或以下数值比较 | 用 `key` 指定区分大小写的属性名。仅取请求的短标量，省略凭据、链接、模型数据、手册等字段。 |

`spec` 的数值比较使用与 `parts.search` 一致的带单位十进制和闭区间。

- `within` 要求观测上下界都落在指定范围内。可用 `100nF` 核对是否恰好为 `0.1μF`。
- `covers` 要求观测范围覆盖所需区间。如要求 `-40~85℃`，库声明 `-55..125°C` 可命中。
- `gte` 用观测下界核对最小值，`lte` 用观测上界核对最大值。请求填单个带单位的量。

需要考虑相对容差时，显式指定独立属性 `tolerance_key`，把该字段的 `±1%` 或 `1%` 等 0～100% 的单一百分数按对称容差处理。最大偏移为标称值绝对值乘以此比例。未指定时只核对声明值。带内嵌容差的复合文本、单侧或不对称容差、缺字段、缺单位、量纲不同、无法精确表示的边界都保留为证据不足。温度等区间可直接用 `covers` 核对，避免再指定公差。

## 读结果

- `summary` 给出各档数量。按 `matched` 全部必需条件命中、`unknown` 证据不足、`conflict` 至少一项必需条件冲突排列。明确冲突优先于同一器件的缺值。同档按 `preference_matches` 降序，并列保留输入顺序。偏好命中数不改变分档。
- `items[].candidate_index` 从 0 开始指向原清单。身份核对通过后，逐项的 `requirements`、`preferences` 与请求顺序一致。查看 `observed`、`status`、可选 `tolerance` 和换算后的 `bounds`。上下界采用十进制字符串并附单位。证据不足时查看 `reason`。
- `identity_verified:false` 时查看 `issue`。器件缺失、供应商料号不一致或显式单元无法唯一确认时，该项只保留请求身份和问题，归入证据不足。请重新从库核对。系统库归属在本次读取前后不一致时整批停止。
- 只有 `identity_verified:true` 的行附带 `declarations`。例如厂商 `manufacturer`、厂商型号 `model`、供应商 `supplier` 和同库关联封装名 `package`。字段缺失、过长或被安全过滤时保留 `null`。料号以该行核实过的 `expected_part` 为准。根级 `observed_at` 是本次观察时间。
- `declarations.datasheet` 含 `status`、`url`、`content_read:false`。`declared_https` 表示系统库声明的链接通过与 `parts.inspect` 相同的 HTTPS 域名及格式筛查。无声明为 `not_reported`，被过滤为 `omitted`，这两种的地址都为 `null`。未打开文档、跟随跳转或核对内容适用性。
- `stock_verified:false` 与 `price_verified:false` 表示此次未核实库存和价格。选型排序只用请求中的参数证据，采购前请另行核对。
- 结果仅覆盖这次读取的声明和所选几何计数。相同数量不能证明引脚定义、焊盘位置、板上适配或电气等效。库存、价格、手册正文及实际工作条件需要另行核实。
