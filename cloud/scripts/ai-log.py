#!/usr/bin/env python3
"""看最近的 AI 记录对话（复盘用）。用法：scripts/ai-log.py [用户名=valyli] [天数=7]"""
import datetime as dt, json, pathlib, sys
import boto3
from boto3.dynamodb.conditions import Key
root = pathlib.Path(__file__).resolve().parents[1]
user = sys.argv[1] if len(sys.argv) > 1 else "valyli"
days = int(sys.argv[2]) if len(sys.argv) > 2 else 7
table = json.load(open(root / "cdk-outputs.json"))["LoopHabits"]["TableName"]
t = boto3.resource("dynamodb", region_name="ap-northeast-1").Table(table)
since = int((dt.datetime.now().timestamp() - days * 86400) * 1000)
r = t.query(KeyConditionExpression=Key("owner").eq(user) & Key("id").between(f"ailog#{since}", "ailog#9"))
for it in r["Items"]:
    ts = dt.datetime.fromtimestamp(int(it["id"].split("#")[1]) / 1000, dt.timezone(dt.timedelta(hours=8)))
    out = json.loads(it["out"])
    print(f"\n[{ts:%m-%d %H:%M}] ({it['src']}, {int(it['ms'])} ms) 用户：{it['text']}")
    print(f"  → {out['action']}：{out['message']}")
    for i in out.get("items", []):
        print(f"     · {i['date']} {i['habitKey'][:8]} {i['kind']} {i['amount']:g} {i['notes']}")
