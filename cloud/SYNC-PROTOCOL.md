# Loop 云同步协议 v1

手机 App（Loop Habit Tracker 改版）、云端 API、网页门户三方共用这份约定。改协议要三方一起改。

## 1. 同步什么

只同步用户自己录入的数据：

- **习惯**：`Habit` 的全部可编辑字段
- **打卡记录**：每个习惯的 `originalEntries`（手动录入的），不同步 `computedEntries`、分数、连续天数，这些由各端自己按 Loop 的算法从原始数据算出来

## 2. 记录格式

每条记录是一个 JSON 对象，用 `(kind, key)` 唯一确定。

### 习惯 `kind = "habit"`

```json
{
  "kind": "habit",
  "key": "<habit uuid>",
  "updatedAt": 1764300000000,
  "deleted": false,
  "data": {
    "name": "跑步",
    "question": "今天跑步了吗？",
    "description": "",
    "category": "",
    "color": 8,
    "freqNum": 3,
    "freqDen": 7,
    "type": 1,
    "targetType": 0,
    "targetValue": 5.0,
    "unit": "km",
    "archived": false,
    "position": 0,
    "reminder": { "hour": 7, "minute": 0, "days": 127 }
  }
}
```

| 字段 | 含义（和 Loop 的 `Habit` 一一对应） |
|---|---|
| key | `Habit.uuid`（32 位十六进制） |
| color | `PaletteColor.paletteIndex`（0–19） |
| freqNum / freqDen | `Frequency.numerator / denominator` |
| type | `HabitType.value`：0 = 是/否，1 = 数值 |
| targetType | `NumericalHabitType.value`：0 = 至少，1 = 至多 |
| targetValue | `Habit.targetValue`（数值习惯的目标，原值，不乘 1000） |
| reminder | 没有提醒时为 `null`；`days` 是 `WeekdayList.toInteger()` 的打包值，原样传 |
| position | `Habit.position`（列表顺序） |

### 打卡记录 `kind = "entry"`

```json
{
  "kind": "entry",
  "key": "<habit uuid>/2026-11-28",
  "updatedAt": 1764300000000,
  "deleted": false,
  "data": { "value": 2, "notes": "" }
}
```

- `key` = 习惯 uuid + `/` + 日期（`YYYY-MM-DD`，即 Loop 的 `LocalDate`）
- `value` 是 Loop 的 `Entry.value` 原值：`YES_MANUAL=2`、`SKIP=3`、`NO=0`、`YES_AUTO=1`；数值习惯是"数量 × 1000"的整数（5.2 km 存 5200）
- 记录被清掉（Loop 里变回 `UNKNOWN`）时，发 `deleted: true`

### 通用字段

- `updatedAt`：这条记录**最后一次被用户改动**的时间（发起端本机时钟，Unix 毫秒）
- `deleted`：墓碑。删除习惯时只发习惯的墓碑；各端看到习惯被删，自己丢掉它的打卡记录
- 服务端返回的记录会多一个 `seq`（服务端递增序号）

## 3. 冲突规则

**后写者赢（LWW）**：同一条记录，`updatedAt` 大的生效；相等时服务端已有的不动。只有一个用户，几台设备偶尔同时改，这样就够了。

## 4. API

基址见门户的 `config.json` 里的 `apiUrl`（App 在配对时拿到）。

### `POST /sync`（网页，Cognito JWT）和 `POST /device/sync`（App，设备令牌）

两个接口行为完全一样，只是认证方式不同。App 用 `Authorization: Bearer <设备令牌>`。

请求：

```json
{ "since": 0, "changes": [ /* 记录，最多 500 条 */ ], "client": "android:<设备名>" }
```

响应：

```json
{
  "seq": 1234,
  "changes": [ /* since 之后服务端上所有变化的记录（带 seq），最多 1000 条 */ ],
  "more": false,
  "rejected": [ /* 本次上传里因为服务端更新而没被采用的记录：返回服务端的当前版本 */ ]
}
```

- `since` = 上次同步拿到的 `seq`，第一次是 0
- 本次被采用的记录也会出现在 `changes` 里（带上新的 `seq`），客户端按 LWW 应用时会发现和本地一样，跳过即可
- `more: true` 表示还没取完：用返回的 `seq` 作为 `since`、带上 `"continue": true` 再调一次（`changes` 传空数组），直到 `more: false`
- 普通调用时服务端会从 `since` 往回多看 10 秒（补索引延迟），所以可能收到已经有的记录，按 LWW 跳过即可
- `seq` 是服务端写入时间（微秒），只用来当游标，不要拿来比新旧
- 上传超过 500 条要分批，每批都是一次完整的请求
- 记录字段超长、格式不对 → 整个请求 400，`{"error": "..."}`

### 设备管理（网页，Cognito JWT）

| 接口 | 说明 |
|---|---|
| `GET /devices` | 列出已连接的设备 `[{id, name, createdAt, lastSeenAt}]` |
| `POST /devices` `{name}` | 新建设备令牌，返回 `{id, token, pairUrl}`；`token` 只返回这一次 |
| `DELETE /devices/{id}` | 吊销 |

`pairUrl` 形如 `loophabits://pair?api=<urlencoded apiUrl>&token=<token>`。App 注册这个链接，手机上点一下就完成配对。

## 5. 客户端要点

- 客户端自己记住两样东西：上次的 `seq`，以及每条记录上次同步时的内容摘要（用来判断"本地改过没有"）
- 同步一轮 = 先算出本地改过的记录（`updatedAt` 取当前时间）→ 分批上传 → 按 LWW 应用服务端返回的变化 → 更新 `seq` 和摘要
- 应用服务端变化时**不要**再当成本地改动发回去
- 网络失败就下次再试，不丢本地改动

## 6. AI 记录（可选功能）

`POST /ai/log`（网页，Cognito JWT）和 `POST /device/ai/log`（App，`Authorization: Bearer <设备令牌>`）行为一样。服务端只读用户的习惯定义，**不写任何数据**；结果是建议，由客户端让用户确认后，像普通打卡一样写进本地并同步。

请求：

```json
{ "text": "早上跑了5公里，晚上陪孩子玩了1小时", "history": [{"role": "user", "content": "..."}, {"role": "assistant", "content": "..."}], "today": "2026-11-28" }
```

- `text` 最多 1000 字；`history` 是这一轮对话里之前的内容（user 的原话、assistant 的 `message`），最多 12 条，用来回答 AI 的追问；用户确认或取消后，下一句从空 history 开始
- `today` 用客户端的"今天"（考虑"凌晨 3 点后才算新的一天"设置）

响应：

```json
{
  "action": "record",            // record：有建议的记录 | ask：message 是一个追问 | none：没什么可记
  "message": "记今天：锻炼完成（跑步 5 公里），家庭活动 1 小时。",
  "items": [
    { "habitKey": "<habit uuid>" , "date": "2026-11-28", "kind": "yes", "amount": 0, "notes": "早上跑步5公里" },
    { "habitKey": "new:0", "date": "2026-11-28", "kind": "amount", "amount": 1, "notes": "" }
  ],
  "newHabits": [ { "name": "陪家人", "type": "yesno" | "numeric", "unit": "小时", "reason": "..." } ]
}
```

- `kind`：`yes` → `Entry.value = 2`，`no` → `0`，`skip` → `3`，`amount` → `round(amount × 1000)`
- `habitKey` 是已有习惯的 uuid，或 `new:<下标>`（指 `newHabits` 里的建议，确认时先新建这个习惯）；服务端已经过滤掉不存在的 key 和未来 / 60 天以前的日期
- `newHabits` 里没被 items 引用的，是单纯的新建建议，默认不勾选
- 备注合并：那一天原来就有备注时，新备注用"；"接在后面（已经包含就不重复）
- 新建习惯的默认值：是/否习惯每天 1 次；数值习惯每 7 天、目标 0、单位用建议的 unit
- 错误：400 / 429（每天 300 次上限）/ 401（设备令牌无效）/ 502（模型不可用），body 都是 `{"error": "中文提示"}`
