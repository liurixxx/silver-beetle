const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const db = require('./db');
const { buildTaskBlocks } = require('./task-blocks');

function writeDailyMemory(targetDate, samples, fileEvents, clipboardEvents) {
  fs.mkdirSync(config.memoryDir, { recursive: true });
  const dateKey = formatDateKey(targetDate);
  const blocks = buildTaskBlocks(samples, fileEvents, clipboardEvents);
  const analyzedBlocks = blocks.map((block) => {
    const cached = db.getTaskBlockAnalysis(block.key);
    return {
      time: `${formatTime(block.start)}-${formatTime(block.end)}`,
      category: cached?.analysis?.category || block.categoryLabel,
      summary: cached?.analysis?.summary || block.summary,
      project: cached?.analysis?.project || '',
      nextAction: cached?.analysis?.nextAction || '',
      confidence: cached?.analysis?.confidence || 0,
      files: block.relatedFiles.slice(0, 5),
      domains: block.domains.slice(0, 5)
    };
  });

  const memory = {
    date: dateKey,
    generatedAt: new Date().toISOString(),
    projects: unique(analyzedBlocks.map((item) => item.project).filter(Boolean)),
    nextActions: unique(analyzedBlocks.map((item) => item.nextAction).filter(Boolean)),
    importantFiles: unique(fileEvents.map((item) => item.file_path || item.file_name).filter(Boolean)).slice(0, 30),
    domains: unique(blocks.flatMap((item) => item.domains)).slice(0, 30),
    insights: listDailyInsights(targetDate),
    blocks: analyzedBlocks.slice(-40)
  };

  const jsonPath = path.join(config.memoryDir, `${dateKey}.json`);
  const mdPath = path.join(config.memoryDir, `${dateKey}.md`);
  fs.writeFileSync(jsonPath, JSON.stringify(memory, null, 2), 'utf8');
  fs.writeFileSync(mdPath, renderMemoryMarkdown(memory), 'utf8');
  pruneOldMemory(config.retentionDays);
  return { jsonPath, mdPath, memory };
}

function pruneOldMemory(retentionDays) {
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  for (const entry of fs.readdirSync(config.memoryDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const fullPath = path.join(config.memoryDir, entry.name);
    try {
      if (fs.statSync(fullPath).mtimeMs < cutoff) fs.rmSync(fullPath, { force: true });
    } catch {
      // Ignore files that changed while pruning.
    }
  }
}

function renderMemoryMarkdown(memory) {
  const lines = [`# 银甲虫长期记忆 - ${memory.date}`, ''];
  lines.push('## 项目');
  lines.push(...listOrEmpty(memory.projects));
  lines.push('');
  lines.push('## 下一步');
  lines.push(...listOrEmpty(memory.nextActions));
  lines.push('');
  lines.push('## 重要文件');
  lines.push(...listOrEmpty(memory.importantFiles.slice(0, 15)));
  lines.push('');
  lines.push('## 上下文记忆');
  lines.push(...listOrEmpty(memory.insights.map((item) => `${item.time} ${item.source}：${item.summary}`).slice(0, 20)));
  lines.push('');
  lines.push('## 今日推进');
  for (const block of memory.blocks) {
    const project = block.project ? `；项目：${block.project}` : '';
    const next = block.nextAction ? `；下一步：${block.nextAction}` : '';
    lines.push(`- ${block.time} 【${block.category}】${block.summary}${project}${next}`);
  }
  lines.push('');
  return lines.join('\n');
}

function listDailyInsights(targetDate) {
  const dayStart = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
  const nextDay = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  return db
    .listInsightEventsSince(dayStart.toISOString())
    .filter((event) => new Date(event.captured_at) < nextDay)
    .slice(0, 30)
    .map((event) => ({
      time: formatTime(event.captured_at),
      source: event.source,
      summary: event.summary,
      category: event.category,
      confidence: event.confidence
    }));
}

function listOrEmpty(items) {
  return items.length ? items.map((item) => `- ${item}`) : ['- 暂无'];
}

function unique(items) {
  return [...new Set(items)];
}

function formatDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function formatTime(dateLike) {
  const date = new Date(dateLike);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

module.exports = { writeDailyMemory, pruneOldMemory };
