#!/usr/bin/env bash
# 部署 / 更新 LoopHabits 栈（ap-northeast-1）。可重复执行。
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -I tests/test_api.py
python3 -I tests/test_ai_validate.py
[ -d node_modules ] || npm install --no-fund --no-audit
# AI Lambda：在 Lambda 官方 Python 3.13 arm64 构建镜像里装 Anthropic SDK，预编译的 .pyc 才对得上运行时
#（本机是 3.14，用本机 pip 装的 .pyc 在 Lambda 上用不了，每次冷启动都要现编译整个 SDK，第一句要等 20 秒）
rm -rf .build/ai && mkdir -p .build/ai
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD/.build/ai:/out" public.ecr.aws/sam/build-python3.13:latest-arm64 \
  pip install --quiet --disable-pip-version-check --target /out "anthropic[bedrock]==2.14.0"
cp ai/ai.py .build/ai/
npx cdk deploy LoopHabits --require-approval never --outputs-file cdk-outputs.json
python3 -I -c "import json;o=json.load(open('cdk-outputs.json'))['LoopHabits'];print('\n网址：',o['SiteUrl'],'\nAPI：',o['ApiUrl'])"
