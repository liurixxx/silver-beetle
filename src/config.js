const path = require('node:path');
const os = require('node:os');

const baseDir = path.join(os.homedir(), 'Documents', 'DailyAgent');

module.exports = {
  appName: '银甲虫',
  port: 4788,
  sampleIntervalMs: 30_000,
  clipboardIntervalMs: 120_000,
  screenInsightIntervalMs: 180_000,
  clickInsightCooldownMs: 60_000,
  reportHour: 0,
  reportMinute: 0,
  retentionDays: 3,
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen3:14b',
  ollamaVisionModel: 'qwen2.5vl:7b',
  chromeDebugPort: 9222,
  baseDir,
  dataDir: path.join(baseDir, 'data'),
  reportDir: path.join(baseDir, 'reports'),
  memoryDir: path.join(baseDir, 'memory'),
  projectDir: path.join(baseDir, 'projects'),
  desktopDir: path.join(os.homedir(), 'Desktop')
};
