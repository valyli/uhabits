#!/usr/bin/env python3
"""本机测试用：给测试账号换一个 id token（走 ADMIN_USER_PASSWORD_AUTH，要本机 IAM 凭证）。
用法：scripts/test-token.py [用户名，默认 loop-test]   → 打印 id token
测试账号的密码在 .secrets/<用户名>.txt（scripts/set-user.sh 建的）。别用 valyli 跑测试，会写进真实数据。"""
import json, pathlib, sys, boto3
root = pathlib.Path(__file__).resolve().parents[1]
user = sys.argv[1] if len(sys.argv) > 1 else "loop-test"
o = json.load(open(root / "cdk-outputs.json"))["LoopHabits"]
pw = dict(l.split("=", 1) for l in (root / ".secrets" / f"{user}.txt").read_text().split()).get("password")
r = boto3.client("cognito-idp", region_name="ap-northeast-1").admin_initiate_auth(
    UserPoolId=o["UserPoolId"], ClientId=o["AdminTestClientId"], AuthFlow="ADMIN_USER_PASSWORD_AUTH",
    AuthParameters={"USERNAME": user, "PASSWORD": pw})
print(r["AuthenticationResult"]["IdToken"])
