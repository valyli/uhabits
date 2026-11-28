"""api.py 单元测试（内存假表，不连 AWS）。用法：python3 -I tests/test_api.py"""
import json
import os
import pathlib
import sys
import time

os.environ.setdefault("AWS_DEFAULT_REGION", "ap-northeast-1")
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "lambda"))
import api  # noqa: E402


def ev_cond(c, item):
    """解释 boto3 条件对象（只支持本项目用到的几种）。"""
    op = type(c).__name__
    v = c._values
    if op == "Or":
        return ev_cond(v[0], item) or ev_cond(v[1], item)
    if op == "And":
        return ev_cond(v[0], item) and ev_cond(v[1], item)
    name = v[0].name
    if op == "AttributeNotExists":
        return item is None or name not in item
    if op == "AttributeExists":
        return item is not None and name in item
    if item is None or name not in item:
        return False
    if op == "LessThan":
        return item[name] < v[1]
    if op == "GreaterThan":
        return item[name] > v[1]
    if op == "Equals":
        return item[name] == v[1]
    if op == "BeginsWith":
        return str(item[name]).startswith(v[1])
    raise NotImplementedError(op)


class CondFail(Exception):
    pass


class FakeTable:
    name = "test"

    def __init__(self):
        self.items = {}
        table = self

        class Client:
            class exceptions:
                ConditionalCheckFailedException = CondFail
        self.meta = type("M", (), {"client": Client})()

    def fake_batch_get(self, req):
        keys = req[self.name]["Keys"]
        return {"Responses": {self.name: [dict(self.items[(k["owner"], k["id"])]) for k in keys
                                          if (k["owner"], k["id"]) in self.items]}}

    def get_item(self, Key, ConsistentRead=False):
        v = self.items.get((Key["owner"], Key["id"]))
        return {"Item": dict(v)} if v else {}

    def put_item(self, Item, ConditionExpression=None):
        k = (Item["owner"], Item["id"])
        if ConditionExpression is not None and not ev_cond(ConditionExpression, self.items.get(k)):
            raise CondFail()
        self.items[k] = dict(Item)

    def delete_item(self, Key):
        self.items.pop((Key["owner"], Key["id"]), None)

    def update_item(self, Key, UpdateExpression, ExpressionAttributeValues, ConditionExpression=None, **kw):
        k = (Key["owner"], Key["id"])
        if ConditionExpression is not None and not ev_cond(ConditionExpression, self.items.get(k)):
            raise CondFail()
        n, v = UpdateExpression[4:].split(" = ")
        self.items[k][n] = ExpressionAttributeValues[v]

    def query(self, KeyConditionExpression, IndexName=None, Limit=None, **kw):
        items = [dict(v) for v in self.items.values() if ev_cond(KeyConditionExpression, v)
                 and not (getattr(self, "hide_new", False) and v.get("key", "").endswith("2026-11-26"))]
        if IndexName == "bySeq":
            items = sorted((i for i in items if "seq" in i), key=lambda i: i["seq"])
        else:
            items.sort(key=lambda i: i["id"])
        out = {"Items": items[:Limit] if Limit else items}
        if Limit and len(items) > Limit:
            out["LastEvaluatedKey"] = {"x": 1}
        return out


api.TABLE = FakeTable()
api.API_URL = "https://example.execute-api.ap-northeast-1.amazonaws.com"


def jwt_ev(route, body=None, user="valyli", path=None):
    return {"routeKey": route, "body": json.dumps(body or {}),
            "requestContext": {"authorizer": {"jwt": {"claims": {"username": user}}}},
            "pathParameters": path or {}}


def dev_ev(token, body):
    return {"routeKey": "POST /device/sync", "body": json.dumps(body), "headers": {"Authorization": "Bearer " + token}}


def call(e):
    r = api.handler(e)
    return r["statusCode"], json.loads(r["body"])


U = "0123456789abcdef0123456789abcdef"
HABIT = {"name": "跑步", "question": "跑了吗", "description": "", "category": "", "color": 8, "freqNum": 3,
         "freqDen": 7, "type": 1, "targetType": 0, "targetValue": 5, "unit": "km", "archived": False,
         "position": 0, "reminder": {"hour": 7, "minute": 0, "days": 127}}


def habit(ts, **over):
    d = dict(HABIT, **over)
    return {"kind": "habit", "key": U, "updatedAt": ts, "deleted": False, "data": d}


def entry(date, value, ts, notes=""):
    return {"kind": "entry", "key": f"{U}/{date}", "updatedAt": ts, "deleted": False, "data": {"value": value, "notes": notes}}


def test_all():
    # 设备配对
    s, b = call(jwt_ev("POST /devices", {"name": "Pixel"}))
    assert s == 200 and b["token"] and b["pairUrl"].startswith("loophabits://pair?api="), b
    tok, dev = b["token"], b["id"]
    s, b = call(jwt_ev("GET /devices"))
    assert s == 200 and b["devices"][0]["name"] == "Pixel"

    # 无效令牌
    s, _ = call(dev_ev("x" * 40, {"since": 0}))
    assert s == 401
    s, _ = call({"routeKey": "POST /device/sync", "body": "{}", "headers": {}})
    assert s == 401

    # App 上传习惯 + 两条打卡
    s, b = call(dev_ev(tok, {"since": 0, "changes": [habit(1000), entry("2026-11-27", 5200, 1000), entry("2026-11-28", 3000, 1000)]}))
    assert s == 200, b
    assert len(b["changes"]) == 3 and not b["rejected"] and not b["more"], b
    seq1 = b["seq"]
    assert api.TABLE.items[("valyli", "d#" + dev)].get("lastSeenAt")

    # 模拟 GSI 延迟：查询暂时看不到刚写的记录，响应里也要带上
    api.TABLE.hide_new = True
    s, b2 = call(dev_ev(tok, {"since": seq1, "changes": [entry("2026-11-26", 1000, 1500)]}))
    api.TABLE.hide_new = False
    assert any(c["key"] == f"{U}/2026-11-26" for c in b2["changes"]), b2

    # 网页读到同样的数据
    s, b = call(jwt_ev("POST /sync", {"since": 0}))
    assert {c["key"] for c in b["changes"]} == {U, f"{U}/2026-11-26", f"{U}/2026-11-27", f"{U}/2026-11-28"}
    h = [c for c in b["changes"] if c["kind"] == "habit"][0]
    assert h["data"]["unit"] == "km" and h["data"]["targetValue"] == 5.0 and h["data"]["reminder"]["days"] == 127

    # LWW：旧的改动被拒，返回服务端版本
    s, b = call(jwt_ev("POST /sync", {"since": seq1, "changes": [habit(500, name="旧名字")]}))
    assert len(b["rejected"]) == 1 and b["rejected"][0]["data"]["name"] == "跑步", b
    # 新的改动生效
    s, b = call(jwt_ev("POST /sync", {"since": seq1, "changes": [habit(2000, name="晨跑")]}))
    assert not b["rejected"]
    assert any(c["key"] == U and c["data"]["name"] == "晨跑" for c in b["changes"])
    # 同样的时间戳、同样内容重发：不算冲突
    s, b = call(jwt_ev("POST /sync", {"since": 0, "changes": [habit(2000, name="晨跑")]}))
    assert not b["rejected"], b

    # 删除打卡（墓碑）
    s, b = call(dev_ev(tok, {"since": 0, "changes": [{"kind": "entry", "key": f"{U}/2026-11-28", "updatedAt": 3000, "deleted": True}]}))
    e = [c for c in b["changes"] if c["key"] == f"{U}/2026-11-28"][0]
    assert e["deleted"] is True and e["data"] is None

    # 校验
    for bad in [{"kind": "x", "key": U, "updatedAt": 1}, {"kind": "habit", "key": "bad key", "updatedAt": 1, "data": HABIT},
                {"kind": "entry", "key": f"{U}/2026-1-1", "updatedAt": 1, "data": {"value": 1}},
                habit(1, name="x" * 300), habit(1, color="red"), habit(1, reminder={"hour": 25, "minute": 0, "days": 1})]:
        s, b = call(jwt_ev("POST /sync", {"since": 0, "changes": [bad]}))
        assert s == 400, (bad, b)
    s, b = call(jwt_ev("POST /sync", {"since": 0, "changes": [entry("2026-01-01", 2, 1)] * 501}))
    assert s == 400

    # 翻页
    many = [entry(f"2025-{1 + i // 28:02d}-{1 + i % 28:02d}", 2, 5000) for i in range(300)]
    for i in range(0, 300, 100):
        call(dev_ev(tok, {"since": 0, "changes": many[i:i + 100]}))
    old = api.PAGE
    api.PAGE = 100
    seen, since, cont, rounds = set(), 0, False, 0
    while True:
        s, b = call(jwt_ev("POST /sync", {"since": since, "continue": cont}))
        seen |= {c["key"] for c in b["changes"]}
        since, cont, rounds = b["seq"], True, rounds + 1
        if not b["more"]:
            break
        assert rounds < 20
    api.PAGE = old
    assert len(seen) == 304, len(seen)

    # 用户隔离
    s, b = call(jwt_ev("POST /sync", {"since": 0}, user="other"))
    assert b["changes"] == []

    # 吊销设备
    s, b = call(jwt_ev("DELETE /devices/{id}", path={"id": dev}))
    assert s == 200
    s, _ = call(dev_ev(tok, {"since": 0}))
    assert s == 401
    print("all tests passed")


if __name__ == "__main__":
    test_all()
