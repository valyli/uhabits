#!/usr/bin/env bash
# 建（或重设）登录账号。自助注册是关的。密码从文件读，写一份到 .secrets/<用户名>.txt（仅本人可读）。
# 用法：scripts/set-user.sh <用户名> <邮箱> <密码文件>
set -euo pipefail
cd "$(dirname "$0")/.."
USER_NAME="${1:?用法: set-user.sh <用户名> <邮箱> <密码文件>}"
EMAIL="${2:?}"
PASS=$(tr -d '\r\n' < "${3:?}")
REGION=ap-northeast-1
POOL=$(python3 -I -c "import json;print(json.load(open('cdk-outputs.json'))['LoopHabits']['UserPoolId'])")

if ! aws cognito-idp admin-get-user --region "$REGION" --user-pool-id "$POOL" --username "$USER_NAME" >/dev/null 2>&1; then
  aws cognito-idp admin-create-user --region "$REGION" --user-pool-id "$POOL" --username "$USER_NAME" \
    --user-attributes Name=email,Value="$EMAIL" Name=email_verified,Value=true \
    --message-action SUPPRESS >/dev/null
fi
aws cognito-idp admin-set-user-password --region "$REGION" --user-pool-id "$POOL" \
  --username "$USER_NAME" --password "$PASS" --permanent

mkdir -p .secrets && chmod 700 .secrets
umask 077
printf 'username=%s\npassword=%s\n' "$USER_NAME" "$PASS" > ".secrets/$USER_NAME.txt"
echo "账号 $USER_NAME 已就绪"
