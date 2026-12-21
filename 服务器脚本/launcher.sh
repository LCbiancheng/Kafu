#!/bin/bash
export DISPLAY=:99 HOME=/home/ubuntu

# 虚拟显示（Chrome 需要 X 环境；后台标签页靠它不被判后台）
pgrep -x Xvfb >/dev/null || { Xvfb :99 -screen 0 1400x900x24 >/dev/null 2>&1 & sleep 1; }
# 窗口管理器：让 Chrome 窗口获得焦点
pgrep -x fluxbox >/dev/null || { fluxbox >/dev/null 2>&1 & }

/opt/google/chrome/google-chrome \
  --user-data-dir=/home/ubuntu/chrome-profile \
  --remote-debugging-port=9222 \
  --no-sandbox --disable-gpu --no-first-run --no-default-browser-check --disable-infobars \
  --window-size=1400,900 --start-maximized \
  --disable-background-timer-throttling \
  --disable-backgrounding-occluded-windows \
  --disable-renderer-backgrounding \
  --disable-features=CalculateNativeWinOcclusion \
  --autoplay-policy=no-user-gesture-required \
  "about:blank" &
CHROME_PID=$!

for i in $(seq 1 40); do
  curl -s --max-time 2 http://127.0.0.1:9222/json/version >/dev/null 2>&1 && break
  sleep 1
done
sleep 2
python3 /home/ubuntu/grab/load_ext.py 2>&1
for i in $(seq 1 30); do
  curl -s --max-time 2 http://127.0.0.1:9222/json/list 2>/dev/null | grep -q "hgeinni" && { echo "[launcher] 扩展已加载"; break; }
  sleep 1
done
sleep 2
python3 /home/ubuntu/grab/navigate.py 2>&1
wait $CHROME_PID
