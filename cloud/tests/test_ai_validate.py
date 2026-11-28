import sys, datetime as dt
import os; sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "ai")); os.environ.setdefault("AWS_DEFAULT_REGION", "ap-northeast-1")
import ai
H = [{"key": "a"*32, "name": "跑步", "type": "numeric", "unit": "公里"}, {"key": "b"*32, "name": "读书", "type": "yesno"}]
T = dt.date(2026, 11, 28)
def run(items, new=None):
    return ai.validate({"action": "record", "message": "记一下。", "items": items, "newHabits": new or []}, H, T)
it = lambda k, kind, amt=0: {"habitKey": k, "date": "2026-11-28", "kind": kind, "amount": amt, "notes": ""}
r = run([it("a"*32, "yes")]); assert r["action"] == "ask" and "跑步有多少公里" in r["message"] and not r["items"], r
r = run([it("a"*32, "yes"), it("b"*32, "yes")]); assert r["action"] == "record" and len(r["items"]) == 1 and "另外" in r["message"], r
r = run([it("a"*32, "no")]); assert r["items"][0]["kind"] == "amount" and r["items"][0]["amount"] == 0
r = run([it("b"*32, "amount", 1)]); assert r["items"][0]["kind"] == "yes"
r = run([it("new:0", "yes")], [{"name": "拉伸", "type": "numeric", "unit": "分钟", "reason": ""}]); assert r["action"] == "ask" and "拉伸有多少分钟" in r["message"], r
r = run([it("a"*32, "amount", 5)]); assert r["items"][0]["amount"] == 5
r = run([dict(it("b"*32, "yes"), date="2026-12-01")]); assert r["action"] == "none"
print("validate tests passed")
