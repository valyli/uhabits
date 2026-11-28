"""Loop 云同步 API（协议见 cloud/SYNC-PROTOCOL.md）。

  POST   /sync            网页同步（Cognito JWT，HTTP API 已校验）
  POST   /device/sync     App 同步（Authorization: Bearer <设备令牌>，这里自己校验）
  GET    /devices         列出设备
  POST   /devices         新建设备令牌 {"name"} → {"id", "token", "pairUrl"}
  DELETE /devices/{id}    吊销设备

表结构（owner + id）：
  owner=<用户>,  id="r#habit#<uuid>" / "r#entry#<uuid>/<日期>"   记录；seq 进 GSI bySeq
  owner=<用户>,  id="d#<设备 id>"                                设备
  owner="#token", id="<令牌 sha256>"                             令牌 → 用户、设备
"""
import base64
import hashlib
import json
import os
import re
import secrets
import time
import urllib.parse

import boto3
from boto3.dynamodb.conditions import Attr, Key

TABLE = boto3.resource("dynamodb").Table(os.environ.get("TABLE", "test"))
API_URL = os.environ.get("API_URL", "")
MAX_CHANGES = 500
PAGE = 1000
OVERLAP_US = 10_000_000        # 增量查询往回多看 10 秒，补上 GSI 的延迟
MAX_DEVICES = 20

HABIT_KEY = re.compile(r"^[0-9a-fA-F-]{8,64}$")
ENTRY_KEY = re.compile(r"^([0-9a-fA-F-]{8,64})/(\d{4}-\d{2}-\d{2})$")


class BadRequest(Exception):
    pass


class Unauthorized(Exception):
    pass


def resp(status, body):
    return {"statusCode": status,
            "headers": {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"},
            "body": json.dumps(body, ensure_ascii=False)}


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


def jwt_owner(event):
    claims = event["requestContext"]["authorizer"]["jwt"]["claims"]
    return claims.get("username") or claims.get("cognito:username") or claims["sub"]


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def device_owner(event):
    h = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    auth = h.get("authorization", "")
    if not auth.lower().startswith("bearer "):
        raise Unauthorized()
    token = auth[7:].strip()
    if not (20 <= len(token) <= 200):
        raise Unauthorized()
    item = TABLE.get_item(Key={"owner": "#token", "id": token_hash(token)}).get("Item")
    if not item:
        raise Unauthorized()
    now = int(time.time() * 1000)
    # 记一下最近一次使用（不影响同步结果）
    try:
        TABLE.update_item(Key={"owner": item["user"], "id": "d#" + item["device"]},
                          UpdateExpression="SET lastSeenAt = :t", ExpressionAttributeValues={":t": now},
                          ConditionExpression=Attr("id").exists())
    except Exception:
        pass
    return item["user"], item["device"]


# ---------------------------------------------------------------- 校验
def _str(d, k, limit, default=""):
    v = d.get(k, default)
    if v is None:
        v = ""
    if not isinstance(v, str) or len(v) > limit:
        raise BadRequest(f"{k} 格式不对或太长")
    return v


def _int(d, k, lo, hi, default=None):
    v = d.get(k, default)
    if isinstance(v, bool) or not isinstance(v, int) or not (lo <= v <= hi):
        raise BadRequest(f"{k} 不对")
    return v


def clean_habit(d):
    if not isinstance(d, dict):
        raise BadRequest("habit data 不对")
    out = {
        "name": _str(d, "name", 200), "question": _str(d, "question", 500),
        "description": _str(d, "description", 5000), "category": _str(d, "category", 100),
        "color": _int(d, "color", 0, 99, 8), "freqNum": _int(d, "freqNum", 1, 1000, 1),
        "freqDen": _int(d, "freqDen", 1, 1000, 1), "type": _int(d, "type", 0, 1, 0),
        "targetType": _int(d, "targetType", 0, 1, 0), "unit": _str(d, "unit", 50),
        "position": _int(d, "position", -10**9, 10**9, 0),
    }
    tv = d.get("targetValue", 0)
    if isinstance(tv, bool) or not isinstance(tv, (int, float)) or abs(tv) > 1e12:
        raise BadRequest("targetValue 不对")
    out["targetValue"] = float(tv)
    arch = d.get("archived", False)
    if not isinstance(arch, bool):
        raise BadRequest("archived 不对")
    out["archived"] = arch
    r = d.get("reminder")
    if r is not None:
        if not isinstance(r, dict):
            raise BadRequest("reminder 不对")
        r = {"hour": _int(r, "hour", 0, 23), "minute": _int(r, "minute", 0, 59), "days": _int(r, "days", 0, 127)}
    out["reminder"] = r
    return out


def clean_entry(d):
    if not isinstance(d, dict):
        raise BadRequest("entry data 不对")
    return {"value": _int(d, "value", -1, 10**12), "notes": _str(d, "notes", 5000)}


def clean_record(r):
    if not isinstance(r, dict):
        raise BadRequest("记录格式不对")
    kind, key = r.get("kind"), r.get("key")
    if kind == "habit":
        if not isinstance(key, str) or not HABIT_KEY.match(key):
            raise BadRequest("habit key 不对")
    elif kind == "entry":
        if not isinstance(key, str) or not ENTRY_KEY.match(key):
            raise BadRequest("entry key 不对")
    else:
        raise BadRequest("kind 不对")
    ua = r.get("updatedAt")
    if isinstance(ua, bool) or not isinstance(ua, int) or not (0 < ua < 10**14):
        raise BadRequest("updatedAt 不对")
    deleted = r.get("deleted", False)
    if not isinstance(deleted, bool):
        raise BadRequest("deleted 不对")
    data = None
    if not deleted:
        data = clean_habit(r.get("data")) if kind == "habit" else clean_entry(r.get("data"))
    elif r.get("data") is not None:
        data = clean_habit(r["data"]) if kind == "habit" else clean_entry(r["data"])
    return {"kind": kind, "key": key, "updatedAt": ua, "deleted": deleted, "data": data}


# ---------------------------------------------------------------- 存储
def rid(rec):
    return f"r#{rec['kind']}#{rec['key']}"


def to_out(item):
    return {"kind": item["kind"], "key": item["key"], "updatedAt": int(item["updatedAt"]),
            "deleted": bool(item.get("deleted")), "data": json.loads(item["data"]) if item.get("data") else None,
            "seq": int(item["seq"])}


_last_seq = 0


def next_seq():
    global _last_seq
    _last_seq = max(_last_seq + 1, int(time.time() * 1_000_000))
    return _last_seq


def batch_get(owner, ids):
    out = {}
    ids = list(dict.fromkeys(ids))
    for i in range(0, len(ids), 100):
        req = {TABLE.name: {"Keys": [{"owner": owner, "id": x} for x in ids[i:i + 100]], "ConsistentRead": True}}
        while req:
            r = TABLE.meta.client.batch_get_item(RequestItems=req) if not hasattr(TABLE, "fake_batch_get") \
                else TABLE.fake_batch_get(req)
            for it in r["Responses"].get(TABLE.name, []):
                out[it["id"]] = it
            req = r.get("UnprocessedKeys") or None
    return out


def do_sync(owner, body):
    changes = body.get("changes") or []
    if not isinstance(changes, list) or len(changes) > MAX_CHANGES:
        raise BadRequest(f"changes 最多 {MAX_CHANGES} 条")
    since = body.get("since", 0)
    if isinstance(since, bool) or not isinstance(since, int) or since < 0:
        raise BadRequest("since 不对")
    recs = [clean_record(c) for c in changes]
    # 同一批里重复的 key 只留 updatedAt 最大的
    latest = {}
    for r in recs:
        k = rid(r)
        if k not in latest or r["updatedAt"] >= latest[k]["updatedAt"]:
            latest[k] = r
    existing = batch_get(owner, list(latest))
    rejected, accepted = [], []
    cond = TABLE.meta.client.exceptions.ConditionalCheckFailedException
    for k, r in latest.items():
        cur = existing.get(k)
        if cur is not None and int(cur["updatedAt"]) >= r["updatedAt"]:
            if int(cur["updatedAt"]) > r["updatedAt"] or json.loads(cur.get("data") or "null") != r["data"] \
                    or bool(cur.get("deleted")) != r["deleted"]:
                rejected.append(to_out(cur))
            continue
        item = {"owner": owner, "id": k, "kind": r["kind"], "key": r["key"], "updatedAt": r["updatedAt"],
                "deleted": r["deleted"], "seq": next_seq()}
        if r["data"] is not None:
            item["data"] = json.dumps(r["data"], ensure_ascii=False, separators=(",", ":"))
        try:
            TABLE.put_item(Item=item, ConditionExpression=Attr("id").not_exists() | Attr("updatedAt").lt(r["updatedAt"]))
            accepted.append(item)
        except cond:
            cur = TABLE.get_item(Key={"owner": owner, "id": k}, ConsistentRead=True).get("Item")
            if cur:
                rejected.append(to_out(cur))
    # 增量：普通调用往回多看一段；翻页调用（continue）从上一页末尾精确接着取
    lo = since if body.get("continue") else max(0, since - OVERLAP_US)
    q = TABLE.query(IndexName="bySeq", KeyConditionExpression=Key("owner").eq(owner) & Key("seq").gt(lo),
                    Limit=PAGE)
    items = q.get("Items", [])
    # 本次刚写入的记录可能还没进 GSI，直接合进结果
    byid = {i["id"]: i for i in items}
    for a in accepted:
        if a["id"] not in byid or byid[a["id"]]["seq"] < a["seq"]:
            byid[a["id"]] = a
    out = sorted((to_out(i) for i in byid.values()), key=lambda o: o["seq"])
    more = bool(q.get("LastEvaluatedKey")) and len(items) >= PAGE
    seq = max([since] + [o["seq"] for o in out])
    return {"seq": seq, "changes": out, "more": more, "rejected": rejected}


# ---------------------------------------------------------------- 设备
def list_devices(owner):
    r = TABLE.query(KeyConditionExpression=Key("owner").eq(owner) & Key("id").begins_with("d#"))
    return [{"id": i["id"][2:], "name": i.get("name", ""), "createdAt": int(i.get("createdAt", 0)),
             "lastSeenAt": int(i["lastSeenAt"]) if i.get("lastSeenAt") else None} for i in r.get("Items", [])]


def create_device(owner, body):
    name = (body.get("name") or "我的手机")
    if not isinstance(name, str) or len(name) > 60:
        raise BadRequest("设备名不对")
    if len(list_devices(owner)) >= MAX_DEVICES:
        raise BadRequest(f"最多 {MAX_DEVICES} 台设备，先删掉不用的")
    dev = secrets.token_hex(8)
    token = secrets.token_urlsafe(32)
    now = int(time.time() * 1000)
    TABLE.put_item(Item={"owner": "#token", "id": token_hash(token), "user": owner, "device": dev})
    TABLE.put_item(Item={"owner": owner, "id": "d#" + dev, "name": name.strip() or "我的手机", "createdAt": now,
                         "tokenHash": token_hash(token)})
    pair = "loophabits://pair?" + urllib.parse.urlencode({"api": API_URL, "token": token})
    return {"id": dev, "token": token, "pairUrl": pair}


def delete_device(owner, dev):
    if not re.match(r"^[0-9a-f]{16}$", dev or ""):
        raise BadRequest("设备 id 不对")
    item = TABLE.get_item(Key={"owner": owner, "id": "d#" + dev}).get("Item")
    if not item:
        return {"ok": True}
    TABLE.delete_item(Key={"owner": "#token", "id": item["tokenHash"]})
    TABLE.delete_item(Key={"owner": owner, "id": "d#" + dev})
    return {"ok": True}


# ---------------------------------------------------------------- 入口
def handler(event, context=None):
    route = event.get("routeKey", "")
    try:
        if route == "POST /device/sync":
            owner, _ = device_owner(event)
            return resp(200, do_sync(owner, body_of(event)))
        owner = jwt_owner(event)
        if route == "POST /sync":
            return resp(200, do_sync(owner, body_of(event)))
        if route == "GET /devices":
            return resp(200, {"devices": list_devices(owner)})
        if route == "POST /devices":
            return resp(200, create_device(owner, body_of(event)))
        if route == "DELETE /devices/{id}":
            return resp(200, delete_device(owner, (event.get("pathParameters") or {}).get("id")))
        return resp(404, {"error": "没有这个接口"})
    except Unauthorized:
        return resp(401, {"error": "设备令牌无效，请在网页上重新连接手机"})
    except BadRequest as e:
        return resp(400, {"error": str(e)})
