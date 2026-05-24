const { app, BrowserWindow, Menu, Tray, shell, nativeImage, desktopCapturer } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');
const config = require('./config');
const db = require('./db');
const { startCollectors, setPaused } = require('./collector');
const { generateMarkdownReport, pruneOldReports } = require('./report');
const { startServer } = require('./server');
const { buildTaskBlocks } = require('./task-blocks');
const { analyzeTaskBlocks } = require('./task-analysis');
const { setScreenshotProvider } = require('./vision');
const { startDeepMonitor, stopDeepMonitor } = require('./deep-monitor');

let tray;
let mainWindow;
let server;
let collectorState;
let reportTimer;
let trayRefreshTimer;

function logRuntimeError(prefix, error) {
  const line = `[${new Date().toISOString()}] ${prefix}: ${error?.stack || error?.message || error}\n`;
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.appendFileSync(path.join(config.dataDir, 'runtime-errors.log'), line, 'utf8');
  } catch {
    // Ignore logging failures.
  }
  console.error(line);
}

process.on('uncaughtException', (error) => logRuntimeError('未捕获错误', error));
process.on('unhandledRejection', (error) => logRuntimeError('未处理异步错误', error));

function getAppIcon() {
  const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'daily-agent.png'));
  if (icon.isEmpty()) {
    throw new Error('银甲虫图标加载失败。');
  }
  return icon;
}

function createWindow() {
  const icon = getAppIcon();
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    title: config.appName,
    icon,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  mainWindow.loadURL(`http://localhost:${config.port}`);
  mainWindow.on('close', (event) => {
    if (!app.isQuiting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  const icon = getAppIcon().resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip(config.appName);
  updateTrayMenu();
  tray.on('click', () => showDashboard());
  trayRefreshTimer = setInterval(updateTrayMenu, 5_000);
}

function updateTrayMenu() {
  if (!tray) return;
  const status = collectorState?.paused ? '状态：已暂停' : '状态：运行中';
  const pauseLabel = collectorState?.paused ? '继续采集' : '暂停采集';
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: status, enabled: false },
    {
      label: pauseLabel,
      click: () => togglePaused()
    },
    {
      label: '立即生成今日日报',
      click: () => generateTodayReport()
    },
    {
      label: '打开面板',
      click: () => showDashboard()
    },
    {
      label: '打开可读取 Chrome',
      click: () => openReadableChrome()
    },
    {
      label: '打开日报目录',
      click: () => shell.openPath(config.reportDir)
    }
  ]));
}

function togglePaused() {
  setPaused(collectorState, !collectorState.paused);
  updateTrayMenu();
}

function showDashboard() {
  if (!mainWindow) createWindow();
  mainWindow.show();
  mainWindow.focus();
}

function openReadableChrome() {
  const chromePath = findChromePath();
  if (!chromePath) return;
  const profileDir = path.join(config.baseDir, 'chrome-readable-profile');
  fs.mkdirSync(profileDir, { recursive: true });
  execFile(chromePath, [
    `--remote-debugging-port=${config.chromeDebugPort}`,
    `--user-data-dir=${profileDir}`,
    '--new-window',
    'https://chatgpt.com'
  ], { windowsHide: false });
}

function findChromePath() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ];
  return candidates.find((item) => fs.existsSync(item));
}

function configureAutoLaunch() {
  const settings = app.isPackaged
    ? { openAtLogin: true, path: process.execPath, args: [] }
    : { openAtLogin: true, path: process.execPath, args: [app.getAppPath()] };
  app.setLoginItemSettings(settings);
}

function scheduleDailyReport() {
  const run = () => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(config.reportHour, config.reportMinute, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    const delay = next.getTime() - now.getTime();
    reportTimer = setTimeout(() => {
      generateScheduledReport().catch((error) => {
        console.error('自动日报生成失败:', error);
      });
      run();
    }, delay);
  };
  run();
}

async function generateForDate(targetDate, options = {}) {
  if (options.analyzeBeforeReport) {
    await analyzeBlocksForDate(targetDate);
  }
  const result = generateMarkdownReport(targetDate);
  const cutoff = db.pruneOldData(config.retentionDays);
  pruneOldReports(config.retentionDays);
  return { ...result, cutoff };
}

function generateTodayReport() {
  return generateForDate(new Date());
}

function generateScheduledReport() {
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  return generateForDate(yesterday, { analyzeBeforeReport: true });
}

async function analyzeBlocksForDate(targetDate) {
  const dayStart = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
  const nextDay = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  const samples = db
    .listActivitySince(dayStart.toISOString())
    .filter((sample) => new Date(sample.captured_at) < nextDay);
  const fileEvents = db
    .listFileEventsSince(dayStart.toISOString())
    .filter((event) => new Date(event.captured_at) < nextDay);
  const clipboardEvents = db
    .listClipboardEventsSince(dayStart.toISOString())
    .filter((event) => new Date(event.captured_at) < nextDay);
  const blocks = buildTaskBlocks(samples, fileEvents, clipboardEvents);
  return analyzeTaskBlocks(blocks, { limit: 12 });
}

app.whenReady().then(() => {
  app.setName(config.appName);
  Menu.setApplicationMenu(null);
  setScreenshotProvider(capturePrimaryScreen);
  fs.mkdirSync(config.baseDir, { recursive: true });
  db.openDb();
  collectorState = startCollectors();
  startDeepMonitor(collectorState);
  server = startServer(collectorState, { generateNow: generateTodayReport });
  configureAutoLaunch();
  scheduleDailyReport();
  createTray();
  createWindow();
});

async function capturePrimaryScreen() {
  const powershellImage = await captureScreenWithPowerShell();
  if (powershellImage) return powershellImage;

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1920, height: 1080 }
  });
  const source = sources[0];
  if (!source) return '';
  return source.thumbnail.toPNG().toString('base64');
}

function captureScreenWithPowerShell() {
  const tempPath = path.join(os.tmpdir(), `silver-beetle-screen-${process.pid}-${Date.now()}.png`);
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$path = '${tempPath.replace(/'/g, "''")}'
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$graphics = [System.Drawing.Graphics]::FromImage($bmp)
$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose()
$bmp.Dispose()
`;
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 20_000 },
      (error) => {
        if (error || !fs.existsSync(tempPath)) {
          resolve('');
          return;
        }

        try {
          const image = fs.readFileSync(tempPath).toString('base64');
          fs.rmSync(tempPath, { force: true });
          resolve(image);
        } catch {
          resolve('');
        }
      }
    );
  });
}

app.on('window-all-closed', () => {
  // Keep the tray app alive after the dashboard window is hidden or closed.
});

app.on('before-quit', () => {
  app.isQuiting = true;
  if (reportTimer) clearTimeout(reportTimer);
  if (trayRefreshTimer) clearInterval(trayRefreshTimer);
  if (server) server.close();
  if (collectorState?.watcher) collectorState.watcher.close();
  if (collectorState) stopDeepMonitor(collectorState);
  if (collectorState?.interval) clearInterval(collectorState.interval);
  if (collectorState?.clipboardInterval) clearInterval(collectorState.clipboardInterval);
});
