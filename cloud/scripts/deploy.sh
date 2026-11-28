#!/usr/bin/env bash
# 部署 / 更新 LoopHabits 栈（ap-northeast-1）。可重复执行。
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -I tests/test_api.py
[ -d node_modules ] || npm install --no-fund --no-audit
npx cdk deploy LoopHabits --require-approval never --outputs-file cdk-outputs.json
python3 -I -c "import json;o=json.load(open('cdk-outputs.json'))['LoopHabits'];print('\n网址：',o['SiteUrl'],'\nAPI：',o['ApiUrl'])"
