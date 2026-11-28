#!/usr/bin/env bash
# 部署 / 更新 LoopHabits 栈（ap-northeast-1）。可重复执行。
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -I tests/test_api.py
python3 -I tests/test_ai_validate.py
[ -d node_modules ] || npm install --no-fund --no-audit
# AI Lambda：按 Lambda 的 arm64 + Python 3.13 打包 Anthropic SDK
PIP=${AI_PIP:-$HOME/research/loop-habit-tracker/ai-venv/bin/pip}
rm -rf .build/ai && mkdir -p .build/ai
"$PIP" install --quiet --target .build/ai --platform manylinux2014_aarch64 --implementation cp --python-version 3.13 \
  --only-binary=:all: "anthropic[bedrock]==2.14.0"
cp ai/ai.py .build/ai/
npx cdk deploy LoopHabits --require-approval never --outputs-file cdk-outputs.json
python3 -I -c "import json;o=json.load(open('cdk-outputs.json'))['LoopHabits'];print('\n网址：',o['SiteUrl'],'\nAPI：',o['ApiUrl'])"
