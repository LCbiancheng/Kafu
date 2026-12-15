#!/bin/bash
# 抢单健康看门狗：先自愈登录态，再体检；连续 3 次体检异常才重启 Chrome
FAIL_FILE=/home/ubuntu/grab/watchdog_fails
# 登录态自愈：页面落到 /admin/login 或队列接口 401 时，自动用 .login 里的凭据重登
# 用 python3 显式调用，避免部署后脚本失去执行权限（x 位）导致静默失效。
python3 /home/ubuntu/grab/relogin.py 2>&1 | tail -1
if /home/ubuntu/grab/health.py 2>&1 | grep -q "✓ 正常"; then
  echo 0 > "$FAIL_FILE"
  echo "watchdog: 正常"
else
  FAILS=$(cat "$FAIL_FILE" 2>/dev/null || echo 0)
  FAILS=$((FAILS + 1))
  echo "$FAILS" > "$FAIL_FILE"
  echo "watchdog: 异常第 $FAILS 次"
  if [ "$FAILS" -ge 3 ]; then
    echo "watchdog: 连续 3 次异常，重启 grab-chrome"
    sudo -n systemctl restart grab-chrome
    echo 0 > "$FAIL_FILE"
  fi
fi
