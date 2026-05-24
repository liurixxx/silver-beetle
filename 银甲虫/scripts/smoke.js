const fs = require('node:fs');
const config = require('../src/config');
const db = require('../src/db');
const { generateMarkdownReport } = require('../src/report');

db.openDb();
db.addActivitySample({
  capturedAt: new Date().toISOString(),
  appName: 'SmokeTest',
  windowTitle: 'DailyAgent smoke test'
});
db.addFileEvent({
  capturedAt: new Date().toISOString(),
  fileName: 'smoke.txt',
  eventType: 'modified'
});

const report = generateMarkdownReport(new Date());
if (!fs.existsSync(report.filePath)) {
  throw new Error(`Report was not written: ${report.filePath}`);
}

console.log(`Smoke OK`);
console.log(`Report: ${report.filePath}`);
console.log(`Dashboard: http://localhost:${config.port}`);
