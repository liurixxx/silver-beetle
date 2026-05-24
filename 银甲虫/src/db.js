const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

let db;

function ensureDirs() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.reportDir, { recursive: true });
  fs.mkdirSync(config.memoryDir, { recursive: true });
  fs.mkdirSync(config.projectDir, { recursive: true });
}

function openDb() {
  if (db) return db;
  ensureDirs();
  db = new DatabaseSync(path.join(config.dataDir, 'daily-agent.sqlite'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS activity_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      captured_at TEXT NOT NULL,
      app_name TEXT NOT NULL,
      window_title TEXT NOT NULL,
      browser_domain TEXT NOT NULL DEFAULT '',
      idle_seconds INTEGER NOT NULL DEFAULT 0,
      category TEXT NOT NULL DEFAULT 'unknown',
      category_label TEXT NOT NULL DEFAULT '未识别',
      category_confidence REAL NOT NULL DEFAULT 0,
      category_reason TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS file_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      captured_at TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clipboard_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      captured_at TEXT NOT NULL,
      clipboard_type TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      report_date TEXT NOT NULL UNIQUE,
      generated_at TEXT NOT NULL,
      file_path TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_block_analyses (
      block_key TEXT PRIMARY KEY,
      generated_at TEXT NOT NULL,
      model TEXT NOT NULL,
      analysis_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS insight_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      captured_at TEXT NOT NULL,
      source TEXT NOT NULL,
      trigger TEXT NOT NULL,
      summary TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '未识别',
      confidence REAL NOT NULL DEFAULT 0,
      detail TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_activity_captured_at ON activity_samples(captured_at);
    CREATE INDEX IF NOT EXISTS idx_file_events_captured_at ON file_events(captured_at);
    CREATE INDEX IF NOT EXISTS idx_clipboard_events_captured_at ON clipboard_events(captured_at);
    CREATE INDEX IF NOT EXISTS idx_insight_events_captured_at ON insight_events(captured_at);
  `);
  ensureColumn('activity_samples', 'browser_domain', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('activity_samples', 'idle_seconds', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('activity_samples', 'category', "TEXT NOT NULL DEFAULT 'unknown'");
  ensureColumn('activity_samples', 'category_label', "TEXT NOT NULL DEFAULT '未识别'");
  ensureColumn('activity_samples', 'category_confidence', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('activity_samples', 'category_reason', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('file_events', 'file_path', "TEXT NOT NULL DEFAULT ''");
  return db;
}

function ensureColumn(tableName, columnName, definition) {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
  if (!columns.some((column) => column.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  }
}

function addActivitySample(sample) {
  openDb()
    .prepare(`
      INSERT INTO activity_samples (
        captured_at, app_name, window_title, browser_domain, idle_seconds,
        category, category_label, category_confidence, category_reason
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      sample.capturedAt,
      sample.appName || 'Unknown',
      sample.windowTitle || '',
      sample.browserDomain || '',
      sample.idleSeconds || 0,
      sample.category || 'unknown',
      sample.categoryLabel || '未识别',
      sample.categoryConfidence || 0,
      sample.categoryReason || ''
    );
}

function addFileEvent(event) {
  openDb()
    .prepare('INSERT INTO file_events (captured_at, file_name, file_path, event_type) VALUES (?, ?, ?, ?)')
    .run(event.capturedAt, event.fileName, event.filePath || '', event.eventType);
}

function addClipboardEvent(event) {
  openDb()
    .prepare('INSERT INTO clipboard_events (captured_at, clipboard_type, detail) VALUES (?, ?, ?)')
    .run(event.capturedAt, event.clipboardType, event.detail || '');
}

function addInsightEvent(event) {
  openDb()
    .prepare(`
      INSERT INTO insight_events (captured_at, source, trigger, summary, category, confidence, detail)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      event.capturedAt,
      event.source,
      event.trigger,
      event.summary || '',
      event.category || '未识别',
      event.confidence || 0,
      event.detail || ''
    );
}

function listActivitySince(isoDateTime) {
  return openDb()
    .prepare(`
      SELECT
        captured_at, app_name, window_title, browser_domain, idle_seconds,
        category, category_label, category_confidence, category_reason
      FROM activity_samples
      WHERE captured_at >= ?
      ORDER BY captured_at ASC
    `)
    .all(isoDateTime);
}

function listFileEventsSince(isoDateTime) {
  return openDb()
    .prepare('SELECT captured_at, file_name, file_path, event_type FROM file_events WHERE captured_at >= ? ORDER BY captured_at DESC')
    .all(isoDateTime);
}

function listClipboardEventsSince(isoDateTime) {
  return openDb()
    .prepare('SELECT captured_at, clipboard_type, detail FROM clipboard_events WHERE captured_at >= ? ORDER BY captured_at DESC')
    .all(isoDateTime);
}

function listInsightEventsSince(isoDateTime) {
  return openDb()
    .prepare(`
      SELECT captured_at, source, trigger, summary, category, confidence, detail
      FROM insight_events
      WHERE captured_at >= ?
      ORDER BY captured_at DESC
    `)
    .all(isoDateTime);
}

function saveReport(reportDate, filePath) {
  openDb()
    .prepare(`
      INSERT INTO reports (report_date, generated_at, file_path)
      VALUES (?, ?, ?)
      ON CONFLICT(report_date) DO UPDATE SET generated_at = excluded.generated_at, file_path = excluded.file_path
    `)
    .run(reportDate, new Date().toISOString(), filePath);
}

function listReports() {
  return openDb()
    .prepare('SELECT report_date, generated_at, file_path FROM reports ORDER BY report_date DESC')
    .all();
}

function saveTaskBlockAnalysis(blockKey, model, analysis) {
  openDb()
    .prepare(`
      INSERT INTO task_block_analyses (block_key, generated_at, model, analysis_json)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(block_key) DO UPDATE SET
        generated_at = excluded.generated_at,
        model = excluded.model,
        analysis_json = excluded.analysis_json
    `)
    .run(blockKey, new Date().toISOString(), model, JSON.stringify(analysis));
}

function getTaskBlockAnalysis(blockKey) {
  const row = openDb()
    .prepare('SELECT block_key, generated_at, model, analysis_json FROM task_block_analyses WHERE block_key = ?')
    .get(blockKey);
  if (!row) return null;
  try {
    return {
      blockKey: row.block_key,
      generatedAt: row.generated_at,
      model: row.model,
      analysis: JSON.parse(row.analysis_json)
    };
  } catch {
    return null;
  }
}

function countActivitySince(isoDateTime) {
  const row = openDb()
    .prepare('SELECT COUNT(*) AS count FROM activity_samples WHERE captured_at >= ?')
    .get(isoDateTime);
  return row.count;
}

function pruneOldData(retentionDays) {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const database = openDb();
  database.prepare('DELETE FROM activity_samples WHERE captured_at < ?').run(cutoff);
  database.prepare('DELETE FROM file_events WHERE captured_at < ?').run(cutoff);
  database.prepare('DELETE FROM clipboard_events WHERE captured_at < ?').run(cutoff);
  database.prepare('DELETE FROM insight_events WHERE captured_at < ?').run(cutoff);
  return cutoff;
}

function deleteSamplesByApp(appName) {
  openDb().prepare('DELETE FROM activity_samples WHERE app_name = ?').run(appName);
}

function deleteFileEventsByName(fileName) {
  openDb().prepare('DELETE FROM file_events WHERE file_name = ?').run(fileName);
}

function deleteCorruptWindowTitleSamples() {
  openDb().prepare("DELETE FROM activity_samples WHERE window_title LIKE '%�%'").run();
}

module.exports = {
  openDb,
  addActivitySample,
  addFileEvent,
  addClipboardEvent,
  addInsightEvent,
  listActivitySince,
  listFileEventsSince,
  listClipboardEventsSince,
  listInsightEventsSince,
  countActivitySince,
  saveReport,
  listReports,
  saveTaskBlockAnalysis,
  getTaskBlockAnalysis,
  pruneOldData,
  deleteSamplesByApp,
  deleteFileEventsByName,
  deleteCorruptWindowTitleSamples
};
