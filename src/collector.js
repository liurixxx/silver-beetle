const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const db = require('./db');
const { classifyActivity } = require('./classifier');
const { summarizePrivateText } = require('./private-summary');
const { saveClipboardInsight } = require('./deep-monitor');

const domainCache = new Map();
const domainCacheTtlMs = 10 * 60 * 1000;

const windowScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class WinApi {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
"@
$hwnd = [WinApi]::GetForegroundWindow()
$buffer = New-Object System.Text.StringBuilder 1024
[void][WinApi]::GetWindowText($hwnd, $buffer, $buffer.Capacity)
$pidValue = 0
[void][WinApi]::GetWindowThreadProcessId($hwnd, [ref]$pidValue)
$process = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
[PSCustomObject]@{
  appName = if ($process) { $process.ProcessName } else { "Unknown" }
  windowTitle = $buffer.ToString()
} | ConvertTo-Json -Compress
`;

const idleScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class IdleApi {
  [StructLayout(LayoutKind.Sequential)]
  public struct LASTINPUTINFO {
    public uint cbSize;
    public uint dwTime;
  }
  [DllImport("user32.dll")]
  public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  [DllImport("kernel32.dll")]
  public static extern uint GetTickCount();
}
"@
$info = New-Object IdleApi+LASTINPUTINFO
$info.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($info)
[void][IdleApi]::GetLastInputInfo([ref]$info)
$idleMs = [IdleApi]::GetTickCount() - $info.dwTime
[Math]::Floor($idleMs / 1000)
`;

const clipboardScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$data = [System.Windows.Forms.Clipboard]::GetDataObject()
$formats = @()
if ($data) { $formats = @($data.GetFormats()) }
$type = "empty"
$detail = ""
if ($formats -contains "FileDrop") {
  $files = @([System.Windows.Forms.Clipboard]::GetFileDropList())
  $type = "file"
  $detail = "count=" + $files.Count
} elseif ($formats -contains "Bitmap") {
  $type = "image"
} elseif ($formats -contains "Unicode Text" -or $formats -contains "Text") {
  $text = [System.Windows.Forms.Clipboard]::GetText()
  $type = "text"
  $detail = "length=" + $text.Length
}
[PSCustomObject]@{
  clipboardType = $type
  detail = $detail
  privateText = if ($type -eq "text") { $text.Substring(0, [Math]::Min($text.Length, 8000)) } else { "" }
} | ConvertTo-Json -Compress
`;

function getActiveWindow() {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', windowScript],
      { windowsHide: true, timeout: 10_000 },
      (error, stdout) => {
        if (error) {
          resolve({ appName: 'Unknown', windowTitle: '' });
          return;
        }

        try {
          const parsed = JSON.parse(stdout.trim());
          resolve({
            appName: String(parsed.appName || 'Unknown'),
            windowTitle: sanitizeWindowTitle(parsed.windowTitle || '')
          });
        } catch {
          resolve({ appName: 'Unknown', windowTitle: '' });
        }
      }
    );
  });
}

function getClipboardSummary() {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', clipboardScript],
      { windowsHide: true, timeout: 10_000 },
      (error, stdout) => {
        if (error) {
          resolve({ clipboardType: 'unknown', detail: '' });
          return;
        }

        try {
          const parsed = JSON.parse(stdout.trim());
          resolve({
            clipboardType: String(parsed.clipboardType || 'empty'),
            detail: String(parsed.detail || ''),
            privateText: String(parsed.privateText || '')
          });
        } catch {
          resolve({ clipboardType: 'unknown', detail: '' });
        }
      }
    );
  });
}

function getIdleSeconds() {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', idleScript],
      { windowsHide: true, timeout: 10_000 },
      (error, stdout) => {
        if (error) {
          resolve(0);
          return;
        }

        const value = Number.parseInt(stdout.trim(), 10);
        resolve(Number.isFinite(value) && value >= 0 ? value : 0);
      }
    );
  });
}

function sanitizeWindowTitle(title) {
  return String(title).replace(/\s+/g, ' ').trim();
}

function inferAppName(appName, windowTitle) {
  if (appName && appName !== 'Unknown') return appName;
  const title = String(windowTitle || '').toLowerCase();
  if (title.includes('微信')) return 'Weixin';
  if (title.includes('codex')) return 'Codex';
  if (title.includes('google chrome')) return 'chrome';
  if (title.includes('wps office')) return 'wps';
  return appName || 'Unknown';
}

function createCollectorState() {
  return {
    active: false,
    paused: false,
    lastSample: null,
    lastFileEvents: [],
    lastClipboardEvent: null,
    interval: null,
    clipboardInterval: null,
    watcher: null,
    seenFiles: new Map(),
    lastClipboardSignature: ''
  };
}

async function collectOnce(state) {
  const [activeWindow, idleSeconds] = await Promise.all([getActiveWindow(), getIdleSeconds()]);
  const appName = inferAppName(activeWindow.appName, activeWindow.windowTitle);
  const browserDomain = getBrowserDomain(appName, activeWindow.windowTitle);
  const classification = classifyActivity({
    appName,
    windowTitle: activeWindow.windowTitle,
    browserDomain,
    idleSeconds
  });
  const sample = {
    capturedAt: new Date().toISOString(),
    appName,
    windowTitle: activeWindow.windowTitle,
    browserDomain,
    idleSeconds,
    category: classification.category,
    categoryLabel: classification.categoryLabel,
    categoryConfidence: classification.confidence,
    categoryReason: classification.reason
  };

  state.lastSample = sample;
  if (!state.paused) {
    db.addActivitySample(sample);
  }
  return sample;
}

async function collectClipboardOnce(state) {
  const summary = await getClipboardSummary();
  const signature = `${summary.clipboardType}|${summary.detail}|${hashText(summary.privateText)}`;
  if (signature === state.lastClipboardSignature) return null;

  state.lastClipboardSignature = signature;
  const event = {
    capturedAt: new Date().toISOString(),
    clipboardType: summary.clipboardType,
    detail: summary.detail
  };
  state.lastClipboardEvent = event;
  if (!state.paused) {
    db.addClipboardEvent(event);
    if (summary.clipboardType === 'text' && summary.privateText.trim()) {
      summarizePrivateText(summary.privateText).then(saveClipboardInsight);
    }
  }
  return event;
}

function hashText(text) {
  if (!text) return '';
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
}

function startActivityCollection(state) {
  if (state.interval) return;
  collectOnce(state);
  state.interval = setInterval(() => {
    collectOnce(state);
  }, config.sampleIntervalMs);
}

function startClipboardCollection(state) {
  if (state.clipboardInterval) return;
  collectClipboardOnce(state);
  state.clipboardInterval = setInterval(() => {
    collectClipboardOnce(state);
  }, config.clipboardIntervalMs);
}

function startDesktopFileWatcher(state) {
  fs.mkdirSync(config.desktopDir, { recursive: true });
  primeSeenFiles(state);

  state.watcher = fs.watch(config.desktopDir, { persistent: true }, (eventType, fileName) => {
    if (!fileName) return;
    const cleanName = path.basename(String(fileName));
    const fullPath = path.join(config.desktopDir, cleanName);

    fs.stat(fullPath, (error, stat) => {
      if (error || !stat.isFile()) return;
      const previousMtime = state.seenFiles.get(cleanName);
      const currentMtime = stat.mtimeMs;
      if (previousMtime === currentMtime) return;
      state.seenFiles.set(cleanName, currentMtime);

      const event = {
        capturedAt: new Date().toISOString(),
        fileName: cleanName,
        filePath: fullPath,
        eventType: eventType === 'rename' ? 'changed' : 'modified'
      };
      state.lastFileEvents.unshift(event);
      state.lastFileEvents = state.lastFileEvents.slice(0, 20);
      if (!state.paused) {
        db.addFileEvent(event);
      }
    });
  });
}

function primeSeenFiles(state) {
  for (const entry of fs.readdirSync(config.desktopDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const fileName = entry.name;
    try {
      const stat = fs.statSync(path.join(config.desktopDir, fileName));
      state.seenFiles.set(fileName, stat.mtimeMs);
    } catch {
      // Ignore files that changed while scanning.
    }
  }
}

function startCollectors() {
  const state = createCollectorState();
  state.active = true;
  startActivityCollection(state);
  startClipboardCollection(state);
  startDesktopFileWatcher(state);
  return state;
}

function setPaused(state, paused) {
  state.paused = paused;
  return state.paused;
}

function getBrowserDomain(appName, windowTitle) {
  if (!String(appName).toLowerCase().includes('chrome')) return '';
  const title = stripChromeSuffix(windowTitle);
  if (!title) return '';
  const cached = domainCache.get(title);
  if (cached && Date.now() - cached.checkedAt < domainCacheTtlMs) {
    return cached.domain;
  }
  const domain = findChromeDomainByTitle(title);
  domainCache.set(title, { domain, checkedAt: Date.now() });
  pruneDomainCache();
  return domain;
}

function stripChromeSuffix(windowTitle) {
  return String(windowTitle || '')
    .replace(/\s*-\s*Google Chrome$/i, '')
    .trim();
}

function findChromeDomainByTitle(title) {
  const historyPath = path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'Default', 'History');
  if (!fs.existsSync(historyPath)) return '';

  const tempPath = path.join(os.tmpdir(), `daily-agent-chrome-history-${process.pid}.sqlite`);
  try {
    fs.copyFileSync(historyPath, tempPath);
    const historyDb = new DatabaseSync(tempPath, { readOnly: true });
    const row = historyDb
      .prepare(`
        SELECT url
        FROM urls
        WHERE title = ? OR title LIKE ?
        ORDER BY last_visit_time DESC
        LIMIT 1
      `)
      .get(title, `%${title}%`);
    historyDb.close();
    fs.rmSync(tempPath, { force: true });
    return row?.url ? domainFromUrl(row.url) : '';
  } catch {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup failure for temporary history copy.
    }
    return '';
  }
}

function domainFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function pruneDomainCache() {
  const now = Date.now();
  for (const [title, value] of domainCache.entries()) {
    if (now - value.checkedAt > domainCacheTtlMs) {
      domainCache.delete(title);
    }
  }
}

module.exports = {
  startCollectors,
  collectOnce,
  collectClipboardOnce,
  getActiveWindow,
  getClipboardSummary,
  getIdleSeconds,
  setPaused
};
