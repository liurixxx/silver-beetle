const { spawn } = require('node:child_process');
const config = require('./config');
const db = require('./db');
const { analyzeCurrentScreen } = require('./vision');

const clickScript = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class MouseApi {
  [DllImport("user32.dll")]
  public static extern short GetAsyncKeyState(int vKey);
}
"@
$lastDown = $false
while ($true) {
  $down = ([MouseApi]::GetAsyncKeyState(0x01) -band 0x8000) -ne 0
  if ($down -and -not $lastDown) {
    Write-Output "click"
    [Console]::Out.Flush()
  }
  $lastDown = $down
  Start-Sleep -Milliseconds 200
}
`;

function startDeepMonitor(state) {
  const deepState = {
    screenInterval: null,
    mouseProcess: null,
    lastClickInsightAt: 0,
    clickTimer: null,
    runningScreen: false
  };

  runScreenInsight(state, deepState, '定时屏幕识别');
  deepState.screenInterval = setInterval(() => {
    runScreenInsight(state, deepState, '定时屏幕识别');
  }, config.screenInsightIntervalMs);

  deepState.mouseProcess = startMouseWatcher(state, deepState);
  state.deepMonitor = deepState;
  return deepState;
}

async function runScreenInsight(state, deepState, trigger) {
  if (state.paused || deepState.runningScreen) return;
  deepState.runningScreen = true;
  try {
    const result = await analyzeCurrentScreen({ force: true });
    if (!result.ok || !result.summary) return;
    saveInsight({
      source: '屏幕',
      trigger,
      summary: result.summary,
      category: result.activity || '未识别',
      confidence: result.confidence || 0.4,
      detail: result.visibleText?.length ? result.visibleText.join(' | ') : ''
    });
  } finally {
    deepState.runningScreen = false;
  }
}

function startMouseWatcher(state, deepState) {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', clickScript],
    { windowsHide: true }
  );

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    if (!String(chunk).includes('click')) return;
    scheduleClickInsight(state, deepState);
  });
  child.on('exit', () => {
    if (!state.active) return;
    setTimeout(() => {
      if (state.active) deepState.mouseProcess = startMouseWatcher(state, deepState);
    }, 5000);
  });
  return child;
}

function scheduleClickInsight(state, deepState) {
  const now = Date.now();
  if (state.paused || now - deepState.lastClickInsightAt < config.clickInsightCooldownMs) return;
  deepState.lastClickInsightAt = now;
  if (deepState.clickTimer) clearTimeout(deepState.clickTimer);
  deepState.clickTimer = setTimeout(() => {
    runScreenInsight(state, deepState, '鼠标点击后识别');
  }, 1000);
}

function saveClipboardInsight(summary) {
  if (!summary.ok || !summary.summary) return;
  saveInsight({
    source: '剪贴板',
    trigger: '复制文字后总结',
    summary: summary.summary,
    category: summary.category || '未识别',
    confidence: summary.confidence || 0.5,
    detail: ''
  });
}

function saveInsight(event) {
  db.addInsightEvent({
    capturedAt: new Date().toISOString(),
    source: event.source,
    trigger: event.trigger,
    summary: event.summary,
    category: event.category,
    confidence: event.confidence,
    detail: event.detail
  });
}

function stopDeepMonitor(state) {
  const deepState = state.deepMonitor;
  if (!deepState) return;
  if (deepState.screenInterval) clearInterval(deepState.screenInterval);
  if (deepState.clickTimer) clearTimeout(deepState.clickTimer);
  if (deepState.mouseProcess) deepState.mouseProcess.kill();
}

module.exports = {
  startDeepMonitor,
  stopDeepMonitor,
  saveClipboardInsight
};
