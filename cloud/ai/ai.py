"""AI 记录：把一句话（打字或手机输入法语音转的文字）变成 Loop 的打卡记录。

  POST /ai/log（网页，JWT）或 POST /device/ai/log（App，Bearer 设备令牌）  {"text": "...", "history": [{"role": "user"|"assistant", "content": "..."}], "today": "YYYY-MM-DD"}
              → {"action": "record"|"ask"|"none", "message": "...", "items": [...], "newHabits": [...]}

只给模型看用户的习惯定义（名称、问题、类型、单位、目标），不给打卡历史。结果只是"建议"，由网页让用户确认后再写入。
"""
import base64
import datetime as dt
import json
import os
import re
import time

import boto3
from boto3.dynamodb.conditions import Key

TABLE = boto3.resource("dynamodb").Table(os.environ.get("TABLE", "test"))
MODEL = os.environ.get("AI_MODEL", "anthropic.claude-opus-5-5")
FALLBACK_MODEL = os.environ.get("AI_FALLBACK_MODEL", "anthropic.claude-opus-4-8")
AI_REGION = os.environ.get("AI_REGION", "us-east-1")      # Opus 5.5 在东京的 bedrock-mantle 还没开
DAILY_LIMIT = int(os.environ.get("AI_DAILY_LIMIT", "300"))
MAX_TEXT = 1000
MAX_TURNS = 12

_client = None


def client():
    global _client
    if _client is None:
        from anthropic import AnthropicBedrockMantle, BetaRefusalFallbackMiddleware
        _client = AnthropicBedrockMantle(
            aws_region=AI_REGION,
            middleware=[BetaRefusalFallbackMiddleware([{"model": FALLBACK_MODEL}])],
            timeout=25.0, max_retries=1)
    return _client


# 冷启动时就把 SDK 加载好（算在 Lambda 初始化里），不留给用户的第一句话
if os.environ.get("AWS_LAMBDA_FUNCTION_NAME"):
    try:
        client()
        from anthropic import BetaFallbackState  # noqa: F401
    except Exception as e:  # 初始化失败也别让函数起不来，请求时再试
        print("WARN client init", type(e).__name__, str(e)[:200])


SYSTEM = """你是 valyli 的习惯打卡助手（数据存在 Loop Habit Tracker 里）。用户用打字或手机语音输入告诉你他做了什么，语音转文字可能有错字、口语、没有标点。你的任务是把这些话对应到他已有的习惯上，生成打卡记录；信息不够时问一个简短的问题。

规则：
- 每个习惯每天最多一条记录。日期按用户说的推算（今天、昨天、前天、周一……），默认今天；不能是未来的日期，也不要早于今天 60 天。
- 是/否习惯：做了 → kind="yes"；明确说没做 → "no"；明确说这天不适用（生病、出差没条件等）→ "skip"。amount 填 0。
- 数值习惯：kind="amount"，amount 是按这个习惯的单位换算后的数（"半小时"在单位是分钟的习惯里是 30，"5k" 跑步是 5 公里）。说了做了但没说多少、又推不出来时，要问。
- 时长、细节这类信息，如果习惯本身不记数量，就简短写进 notes（如"陪孩子在公园玩了 1 小时"）。没有就留空字符串。
- 用户说的事和哪个习惯都对不上时，不要硬塞。如果它像是值得长期记录的习惯（比如陪家人、拉伸），在 newHabits 里建议新建（type 用 yesno 或 numeric，numeric 要给 unit），并且可以在 items 里用 habitKey="new:0"（下标对应 newHabits）给它记上这一次。偶发的小事不用建议。
- 只有在确实没法正确记录时才问（action="ask"）：不知道是哪个习惯、数值习惯缺数量、日期说不清。只问一个问题，message 就是这个问题，items 留空。用户回答后结合前面的对话一起记。
- 没有可记的内容（闲聊、问候）→ action="none"，message 简短回应一句。
- action="record" 时，message 用一句话说你准备怎么记，不寒暄、不夸奖。
- habitKey 必须是给你的习惯列表里的 key，或者 "new:<下标>"。

配合用户，别较真：
- 能合理推断就直接记，不要为了确认而追问。用户的说法和习惯名不完全一致时，按用户的意思记，把实际情况写进 notes。例如习惯是"23:30 前收工"，用户说"23:33 收工了"，就记 yes，notes 写"23:33 收工"；用户明确说"今天没按时收工"才记 no。
- 过了零点到凌晨 4 点之间，用户说的"今天""今晚""刚才"，通常指的是前一天（还没睡觉的那一天），按前一天记，message 里写明日期。
- 用户纠正刚才或之前的记录（"不对，是 2 小时""昨天那条记错了"），就按新说法重新给出那一天的记录（会覆盖原来的值），notes 写新的。
- 用户问自己的记录情况（"这周跑了几次""昨天记了什么"），根据"最近的打卡记录"回答，action="none"，message 就是答案，简短准确；记录里没有的不要编。
- 用户说到"已归档的习惯"里的事，告诉他这个习惯已归档、在列表里取消归档才能记，不要追问别的。"""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["action", "message", "items", "newHabits"],
    "properties": {
        "action": {"type": "string", "enum": ["record", "ask", "none"]},
        "message": {"type": "string"},
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["habitKey", "date", "kind", "amount", "notes"],
                "properties": {
                    "habitKey": {"type": "string"},
                    "date": {"type": "string"},
                    "kind": {"type": "string", "enum": ["yes", "no", "skip", "amount"]},
                    "amount": {"type": "number"},
                    "notes": {"type": "string"},
                },
            },
        },
        "newHabits": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["name", "type", "unit", "reason"],
                "properties": {
                    "name": {"type": "string"},
                    "type": {"type": "string", "enum": ["yesno", "numeric"]},
                    "unit": {"type": "string"},
                    "reason": {"type": "string"},
                },
            },
        },
    },
}

WEEKDAYS = "一二三四五六日"


class BadRequest(Exception):
    pass


class TooMany(Exception):
    pass


class Unauthorized(Exception):
    pass


def resp(status, body):
    return {"statusCode": status,
            "headers": {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"},
            "body": json.dumps(body, ensure_ascii=False)}


def owner_of(event):
    """网页走 Cognito JWT（HTTP API 已校验）；App 走 /device/ai/log + 设备令牌（这里校验，和 api.py 同一套令牌）。"""
    if event.get("routeKey") == "POST /device/ai/log":
        import hashlib
        h = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
        auth = h.get("authorization", "")
        token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
        if not (20 <= len(token) <= 200):
            raise Unauthorized()
        item = TABLE.get_item(Key={"owner": "#token", "id": hashlib.sha256(token.encode()).hexdigest()}).get("Item")
        if not item:
            raise Unauthorized()
        return item["user"]
    claims = event["requestContext"]["authorizer"]["jwt"]["claims"]
    return claims.get("username") or claims.get("cognito:username") or claims["sub"]


def body_of(event):
    raw = event.get("body") or "{}"
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode("utf-8")
    try:
        data = json.loads(raw)
    except ValueError:
        raise BadRequest("请求格式不对")
    if not isinstance(data, dict):
        raise BadRequest("请求格式不对")
    return data


def load_recent(owner, habits_all, today, days=14):
    """最近 days 天的打卡，给模型当上下文（回答问题、处理更正）。"""
    names = {k: v for k, v in habits_all.items()}
    items, kw = [], {"KeyConditionExpression": Key("owner").eq(owner) & Key("id").begins_with("r#entry#")}
    while True:
        r = TABLE.query(**kw)
        items += r["Items"]
        if "LastEvaluatedKey" not in r:
            break
        kw["ExclusiveStartKey"] = r["LastEvaluatedKey"]
    since = (today - dt.timedelta(days=days)).isoformat()
    rows = []
    for it in items:
        if it.get("deleted") or not it.get("data"):
            continue
        u, d = it["key"].split("/")
        if d < since or d > today.isoformat() or u not in names:
            continue
        h = names[u]
        v = json.loads(it["data"])
        val = v.get("value", -1)
        if h.get("type") == 1:
            txt = f"{val / 1000:g} {h.get('unit', '')}".strip() if val >= 0 and val != 3 else ("跳过" if val == 3 else "")
        else:
            txt = {2: "完成", 1: "自动完成", 0: "没做", 3: "跳过"}.get(val, "")
        if not txt and not v.get("notes"):
            continue
        rows.append(f"{d} {h.get('name', '')}：{txt}" + (f"（{v['notes'][:80]}）" if v.get("notes") else ""))
    return sorted(rows)


def load_habits_all(owner):
    items, kw = [], {"KeyConditionExpression": Key("owner").eq(owner) & Key("id").begins_with("r#habit#")}
    while True:
        r = TABLE.query(**kw)
        items += r["Items"]
        if "LastEvaluatedKey" not in r:
            break
        kw["ExclusiveStartKey"] = r["LastEvaluatedKey"]
    return {it["key"]: json.loads(it["data"]) for it in items if not it.get("deleted") and it.get("data")}


def load_habits(owner):
    items, kw = [], {"KeyConditionExpression": Key("owner").eq(owner) & Key("id").begins_with("r#habit#")}
    while True:
        r = TABLE.query(**kw)
        items += r["Items"]
        if "LastEvaluatedKey" not in r:
            break
        kw["ExclusiveStartKey"] = r["LastEvaluatedKey"]
    out = []
    for it in items:
        if it.get("deleted") or not it.get("data"):
            continue
        d = json.loads(it["data"])
        if d.get("archived"):
            continue
        h = {"key": it["key"], "name": d.get("name", ""), "type": "numeric" if d.get("type") == 1 else "yesno",
             "position": d.get("position", 0)}
        for k in ("question", "description", "category"):
            if d.get(k):
                h[k] = d[k][:300]
        if h["type"] == "numeric":
            h["unit"] = d.get("unit", "")
            h["target"] = f"{'至多' if d.get('targetType') == 1 else '至少'} {d.get('targetValue', 0):g} {d.get('unit', '')}，每 {d.get('freqDen', 1)} 天"
        else:
            h["frequency"] = f"每 {d.get('freqDen', 1)} 天 {d.get('freqNum', 1)} 次"
        out.append(h)
    out.sort(key=lambda h: h.pop("position"))
    return out


def check_quota(owner, today):
    r = TABLE.update_item(Key={"owner": owner, "id": f"ai#{today}"}, UpdateExpression="ADD n :one",
                          ExpressionAttributeValues={":one": 1}, ReturnValues="UPDATED_NEW")
    if int(r["Attributes"]["n"]) > DAILY_LIMIT:
        raise TooMany()


def clean_history(h):
    if not isinstance(h, list):
        return []
    out = []
    for m in h[-MAX_TURNS:]:
        if isinstance(m, dict) and m.get("role") in ("user", "assistant") and isinstance(m.get("content"), str):
            out.append({"role": m["role"], "content": m["content"][:MAX_TEXT]})
    # 要以 user 开头、user/assistant 交替
    while out and out[0]["role"] != "user":
        out.pop(0)
    alt = []
    for m in out:
        if alt and alt[-1]["role"] == m["role"]:
            alt[-1] = m
        else:
            alt.append(m)
    if alt and alt[-1]["role"] == "user":
        alt.pop()
    return alt


def call_model(habits, today, history, text, now=None, recent=None, archived=None):
    from anthropic import BetaFallbackState
    now = now or (dt.datetime.utcnow() + dt.timedelta(hours=8))
    context = (f"现在是北京时间 {now.strftime('%Y-%m-%d %H:%M')}（周{WEEKDAYS[now.weekday()]}）；"
               f"用户界面上的「今天」是 {today.isoformat()}（周{WEEKDAYS[today.weekday()]}）。\n"
               f"用户的习惯（JSON）：\n{json.dumps(habits, ensure_ascii=False)}\n"
               f"已归档的习惯（不能记）：{'、'.join(archived) if archived else '无'}\n"
               f"最近的打卡记录：\n" + ("\n".join(recent) if recent else "（没有）"))
    messages = [{"role": "user", "content": context + "\n\n下面是对话。"}, {"role": "assistant", "content": "好的。"}]
    messages += history + [{"role": "user", "content": text}]
    state = BetaFallbackState()
    with state:
        r = client().beta.messages.create(
            model=MODEL, max_tokens=4000, system=SYSTEM, messages=messages,
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": SCHEMA}})
    if r.stop_reason == "refusal":
        raise BadRequest("这句话 AI 没法处理，换个说法试试")
    if r.stop_reason == "max_tokens":
        raise BadRequest("说得太多了，分几次说吧")
    txt = next((b.text for b in r.content if b.type == "text"), "")
    return json.loads(txt), r


def validate(out, habits, today):
    keys = {h["key"]: h for h in habits}
    new = out.get("newHabits") or []
    good, missing = [], []
    for it in out.get("items") or []:
        k = it.get("habitKey", "")
        m = re.match(r"^new:(\d+)$", k)
        if not (k in keys or (m and int(m.group(1)) < len(new))):
            continue
        try:
            d = dt.date.fromisoformat(it.get("date", ""))
        except ValueError:
            continue
        if d > today or (today - d).days > 60:
            continue
        # 数值习惯必须有数量：没做 → 0；"做了"但没数 → 不记，改成追问
        numeric = (k in keys and keys[k]["type"] == "numeric") or (m and new[int(m.group(1))].get("type") == "numeric")
        if numeric and it.get("kind") == "no":
            it["kind"], it["amount"] = "amount", 0
        elif numeric and it.get("kind") == "yes":
            name = keys[k]["name"] if k in keys else new[int(m.group(1))].get("name", "")
            unit = keys[k].get("unit", "") if k in keys else new[int(m.group(1))].get("unit", "")
            missing.append(f"{name}{'有多少' + unit if unit else '的数量'}")
            continue
        elif not numeric and it.get("kind") == "amount":
            it["kind"], it["amount"] = ("yes" if (it.get("amount") or 0) > 0 else "no"), 0
        good.append(it)
    out["items"] = good
    if missing:
        q = "、".join(missing) + "？"
        if good:
            out["message"] = (out.get("message") or "").rstrip("。") + f"。另外，{q}"
        else:
            out["action"], out["message"] = "ask", q
    if out["action"] == "record" and not good:
        out["action"] = "none"
    return out


LOG_DAYS = int(os.environ.get("AI_LOG_DAYS", "30"))


def log_turn(owner, event, text, history, out, ms):
    """把这一轮对话存 LOG_DAYS 天（DynamoDB TTL 到期自动删），用来复盘 AI 哪里不配合。AI_LOG_DAYS=0 关闭。"""
    if LOG_DAYS <= 0:
        return
    try:
        now = time.time()
        TABLE.put_item(Item={
            "owner": owner, "id": f"ailog#{int(now * 1000)}#{os.urandom(3).hex()}",
            "src": "app" if event.get("routeKey") == "POST /device/ai/log" else "web",
            "text": text, "history": json.dumps(history, ensure_ascii=False)[:8000],
            "out": json.dumps(out, ensure_ascii=False)[:8000], "ms": ms,
            "expiresAt": int(now + LOG_DAYS * 86400)})
    except Exception as e:
        print("WARN log_turn", type(e).__name__, str(e)[:200])


def handler(event, context=None):
    if event.get("warmup"):   # 定时保温，什么都不做
        return {"ok": True}
    try:
        owner = owner_of(event)
        body = body_of(event)
        text = body.get("text")
        if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT:
            raise BadRequest(f"说点什么吧（最多 {MAX_TEXT} 字）")
        try:
            today = dt.date.fromisoformat(body.get("today", ""))
        except (TypeError, ValueError):
            today = (dt.datetime.utcnow() + dt.timedelta(hours=8)).date()
        check_quota(owner, today.isoformat())
        habits = load_habits(owner)
        all_h = load_habits_all(owner)
        archived = [h.get("name", "") for h in all_h.values() if h.get("archived")]
        now = dt.datetime.utcnow() + dt.timedelta(hours=8)
        recent = load_recent(owner, all_h, max(today, now.date()))
        history = clean_history(body.get("history"))
        t = time.time()
        out, r = call_model(habits, today, history, text.strip(), now=now, recent=recent, archived=archived)
        out = validate(out, habits, max(today, now.date()))
        ms = int((time.time() - t) * 1000)
        print(json.dumps({"ms": ms, "model": r.model, "in": r.usage.input_tokens,
                          "out": r.usage.output_tokens, "action": out["action"], "n": len(out["items"])}))
        log_turn(owner, event, text.strip(), history, out, ms)
        return resp(200, out)
    except BadRequest as e:
        return resp(400, {"error": str(e)})
    except Unauthorized:
        return resp(401, {"error": "设备令牌无效，请在网页上重新连接手机"})
    except TooMany:
        return resp(429, {"error": f"今天 AI 记录已经用了 {DAILY_LIMIT} 次，明天再来"})
    except Exception as e:  # 模型或网络出错：别让网页卡住
        print("ERROR", type(e).__name__, str(e)[:500])
        return resp(502, {"error": "AI 暂时不可用，稍后再试，或者直接手动打卡"})
