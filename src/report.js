const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const db = require('./db');
const { buildTaskBlocks } = require('./task-blocks');
const { writeDailyMemory } = require('./memory');
const { buildProjectMemories } = require('./project-memory');

function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function formatDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatTime(dateLike) {
  const date = new Date(dateLike);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function bucketForTime(dateLike) {
  const hour = new Date(dateLike).getHours();
  if (hour < 12) return '上午';
  if (hour < 18) return '下午';
  return '晚上';
}

function durationLabel(minutes) {
  if (minutes < 60) return `${minutes}分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}小时${rest}分钟` : `${hours}小时`;
}

function summarizeActivity(samples) {
  const appMinutes = new Map();
  const categoryMinutes = new Map();
  let activeMinutes = 0;
  let idleMinutes = 0;
  const segments = [];
  let current = null;

  for (const sample of samples) {
    const key = `${sample.app_name}|${sample.window_title}`;
    const isIdle = Number(sample.idle_seconds || 0) >= 300;
    if (isIdle) {
      idleMinutes += 0.5;
    } else {
      activeMinutes += 0.5;
      appMinutes.set(sample.app_name, (appMinutes.get(sample.app_name) || 0) + 0.5);
      categoryMinutes.set(sample.category_label || '未识别', (categoryMinutes.get(sample.category_label || '未识别') || 0) + 0.5);
    }

    if (!current || current.key !== key) {
      if (current) segments.push(current);
      current = {
        key,
        start: sample.captured_at,
        end: sample.captured_at,
        appName: sample.app_name,
        windowTitle: sample.window_title,
        browserDomain: sample.browser_domain,
        maxIdleSeconds: Number(sample.idle_seconds || 0),
        categoryLabel: sample.category_label || '未识别',
        categoryReason: sample.category_reason || ''
      };
    } else {
      current.end = sample.captured_at;
      current.maxIdleSeconds = Math.max(current.maxIdleSeconds, Number(sample.idle_seconds || 0));
    }
  }
  if (current) segments.push(current);

  const appTotals = [...appMinutes.entries()]
    .map(([appName, halfMinutes]) => ({ appName, minutes: Math.round(halfMinutes) }))
    .filter((item) => item.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes);
  const categoryTotals = [...categoryMinutes.entries()]
    .map(([categoryLabel, halfMinutes]) => ({ categoryLabel, minutes: Math.round(halfMinutes) }))
    .filter((item) => item.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes);

  return { appTotals, categoryTotals, segments, activeMinutes: Math.round(activeMinutes), idleMinutes: Math.round(idleMinutes) };
}

function selectHighlights(segments, bucket) {
  return segments
    .filter((segment) => bucketForTime(segment.start) === bucket)
    .slice(0, 12);
}

function buildSuggestion(appTotals, segments) {
  if (appTotals.length === 0) return '今天采集数据较少，先确认 DailyAgent 是否持续运行。';
  const top = appTotals[0];
  const switches = segments.length;
  if (switches > 60) {
    return `今天上下文切换较多（约 ${switches} 段活动），明天可以把重点任务集中成更长的工作块。`;
  }
  return `今天主要时间集中在 ${top.appName}（${durationLabel(top.minutes)}），可以把相关产出补充到日结或待办里。`;
}

function generateMarkdownReport(targetDate = new Date()) {
  fs.mkdirSync(config.reportDir, { recursive: true });

  const dayStart = startOfLocalDay(targetDate);
  const nextDay = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  const samples = db
    .listActivitySince(dayStart.toISOString())
    .filter((sample) => new Date(sample.captured_at) < nextDay);
  const fileEvents = db
    .listFileEventsSince(dayStart.toISOString())
    .filter((event) => new Date(event.captured_at) < nextDay)
    .slice(0, 30);
  const clipboardEvents = db
    .listClipboardEventsSince(dayStart.toISOString())
    .filter((event) => new Date(event.captured_at) < nextDay)
    .slice(0, 30);
  const insightEvents = db
    .listInsightEventsSince(dayStart.toISOString())
    .filter((event) => new Date(event.captured_at) < nextDay)
    .slice(0, 30);
  const { appTotals, categoryTotals, segments, activeMinutes, idleMinutes } = summarizeActivity(samples);
  const taskBlocks = buildTaskBlocks(samples, fileEvents, clipboardEvents);
  const reportDate = formatDateKey(targetDate);
  const lines = [];

  lines.push(`# 每日活动简报 - ${reportDate}`);
  lines.push('');

  lines.push('## 今日推进');
  lines.push('');
  if (taskBlocks.length === 0) {
    lines.push('- 暂无任务块');
  } else {
    for (const block of taskBlocks.slice(-24)) {
      const cached = db.getTaskBlockAnalysis(block.key);
      const analysis = cached?.analysis;
      const category = analysis?.category || block.categoryLabel;
      const summary = analysis?.summary || block.summary;
      const project = analysis?.project ? `；项目：${analysis.project}` : '';
      const nextAction = analysis?.nextAction ? `；下一步：${analysis.nextAction}` : '';
      lines.push(`- ${formatTime(block.start)}-${formatTime(block.end)} 【${category}】${summary}${project}${nextAction}（活跃 ${durationLabel(block.activeMinutes)}）`);
    }
  }
  lines.push('');

  for (const bucket of ['上午', '下午', '晚上']) {
    lines.push(`## ${bucket}`);
    lines.push('');
    const highlights = selectHighlights(segments, bucket);
    if (highlights.length === 0) {
      lines.push('- 暂无采集记录');
    } else {
      for (const item of highlights) {
        const title = item.windowTitle ? ` - ${item.windowTitle}` : '';
        const domain = item.browserDomain ? `（${item.browserDomain}）` : '';
        const idle = item.maxIdleSeconds >= 300 ? '（可能离开）' : '';
        const category = item.categoryLabel ? `【${item.categoryLabel}】` : '';
        lines.push(`- ${formatTime(item.start)}-${formatTime(item.end)} ${category}${item.appName}${domain}${idle}${title}`);
      }
    }
    lines.push('');
  }

  lines.push('## 应用背景');
  lines.push('');
  lines.push(`- 有效活跃时间：${durationLabel(activeMinutes)}`);
  lines.push(`- 可能离开时间：${durationLabel(idleMinutes)}`);
  lines.push('');
  if (appTotals.length === 0) {
    lines.push('- 暂无数据');
  } else {
    lines.push('| 应用 | 时长 |');
    lines.push('|---|---:|');
    for (const item of appTotals.slice(0, 12)) {
      lines.push(`| ${item.appName} | ${durationLabel(item.minutes)} |`);
    }
  }
  lines.push('');

  lines.push('## 状态分布');
  lines.push('');
  if (categoryTotals.length === 0) {
    lines.push('- 暂无可识别活动');
  } else {
    lines.push('| 类型 | 时长 |');
    lines.push('|---|---:|');
    for (const item of categoryTotals) {
      lines.push(`| ${item.categoryLabel} | ${durationLabel(item.minutes)} |`);
    }
  }
  lines.push('');

  lines.push('## 最近修改的桌面文件');
  lines.push('');
  if (fileEvents.length === 0) {
    lines.push('- 暂无桌面文件变更记录');
  } else {
    const seen = new Set();
    for (const event of fileEvents) {
      const fileLabel = event.file_path || event.file_name;
      if (seen.has(fileLabel)) continue;
      seen.add(fileLabel);
      lines.push(`- ${formatTime(event.captured_at)} ${fileLabel}`);
      if (seen.size >= 20) break;
    }
  }
  lines.push('');

  lines.push('## 上下文记忆');
  lines.push('');
  if (insightEvents.length === 0) {
    lines.push('- 暂无屏幕、点击或剪贴板总结');
  } else {
    for (const event of insightEvents.slice(0, 20)) {
      lines.push(`- ${formatTime(event.captured_at)} 【${event.source}】${event.summary}`);
    }
  }
  lines.push('');

  lines.push('## 剪贴板类型');
  lines.push('');
  if (clipboardEvents.length === 0) {
    lines.push('- 暂无剪贴板变化记录');
  } else {
    for (const event of clipboardEvents.slice(0, 20)) {
      const detail = event.detail ? `（${event.detail}）` : '';
      lines.push(`- ${formatTime(event.captured_at)} ${clipboardTypeLabel(event.clipboard_type)}${detail}`);
    }
  }
  lines.push('');

  lines.push('## 建议');
  lines.push('');
  lines.push(`- ${buildSuggestion(appTotals, segments)}`);
  lines.push('');

  const filePath = path.join(config.reportDir, `${reportDate}.md`);
  fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
  db.saveReport(reportDate, filePath);
  const memory = writeDailyMemory(targetDate, samples, fileEvents, clipboardEvents);
  const projectMemories = buildProjectMemories(targetDate);
  return { reportDate, filePath, memoryPath: memory.mdPath, projects: projectMemories.length, markdown: lines.join('\n') };
}

function pruneOldReports(retentionDays) {
  if (!fs.existsSync(config.reportDir)) return;
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  for (const entry of fs.readdirSync(config.reportDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const fullPath = path.join(config.reportDir, entry.name);
    const stat = fs.statSync(fullPath);
    if (stat.mtimeMs < cutoff) {
      fs.rmSync(fullPath, { force: true });
    }
  }
}

function clipboardTypeLabel(type) {
  const labels = {
    text: '文本',
    image: '图片',
    file: '文件',
    empty: '空',
    unknown: '未知'
  };
  return labels[type] || type;
}

module.exports = {
  generateMarkdownReport,
  pruneOldReports,
  summarizeActivity,
  formatDateKey
};
