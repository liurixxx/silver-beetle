const http = require('node:http');
const config = require('./config');
const db = require('./db');
const { buildTaskBlocks } = require('./task-blocks');

function sinceTodayIso() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

async function askSilverBeetle(question) {
  const value = String(question || '').replace(/\s+/g, ' ').trim();
  if (!value) return { ok: false, error: '问题不能为空', answer: '' };

  const context = buildAssistantContext();
  const prompt = [
    '你是“银甲虫”，一个本地个人助理。',
    '你的任务不是监督用户，而是帮用户接住上下文、整理正在推进的事情、给出下一步。',
    '只根据下面的本地记录回答，不要编造。',
    '回答要用中文，直接、具体、轻松，不要使用考勤、监控、偷懒这类压迫性说法。',
    '如果用户问“我刚才在忙什么”，优先说最近 30 分钟的上下文。',
    '如果用户问“下一步”，给 3 条以内可执行建议。',
    '',
    `用户问题：${value}`,
    '',
    `本地上下文：\n${context}`
  ].join('\n');

  return callOllama(prompt);
}

function buildAssistantContext() {
  const recentCutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const activity = db.listActivitySince(sinceTodayIso()).slice(-160);
  const recentActivity = activity.filter((item) => item.captured_at >= recentCutoff);
  const files = db.listFileEventsSince(sinceTodayIso()).slice(0, 20);
  const clipboard = db.listClipboardEventsSince(sinceTodayIso()).slice(0, 20);
  const insights = db.listInsightEventsSince(sinceTodayIso()).slice(0, 30);
  const recentFiles = files.filter((item) => item.captured_at >= recentCutoff);
  const recentClipboard = clipboard.filter((item) => item.captured_at >= recentCutoff);
  const recentInsights = insights.filter((item) => item.captured_at >= recentCutoff);
  const blocks = buildTaskBlocks(recentActivity.length ? recentActivity : activity, recentFiles, recentClipboard).slice(-16);

  const lines = [];
  lines.push('最近30分钟任务：');
  for (const block of blocks.slice(-10)) {
    const cached = db.getTaskBlockAnalysis(block.key);
    const analysis = cached?.analysis;
    lines.push(`- ${timeLabel(block.start)}-${timeLabel(block.end)} ${analysis?.summary || block.summary}${analysis?.nextAction ? `；下一步：${analysis.nextAction}` : ''}`);
  }

  lines.push('');
  lines.push('最近30分钟上下文记忆：');
  for (const item of (recentInsights.length ? recentInsights : insights).slice(0, 12)) {
    lines.push(`- ${timeLabel(item.captured_at)} ${item.source}：${item.summary}`);
  }

  lines.push('');
  lines.push('最近30分钟窗口：');
  for (const item of (recentActivity.length ? recentActivity : activity).slice(-20)) {
    lines.push(`- ${timeLabel(item.captured_at)} ${item.app_name} ${item.category_label || ''} ${item.window_title || ''}`.trim());
  }

  lines.push('');
  lines.push('最近30分钟文件：');
  for (const item of (recentFiles.length ? recentFiles : files).slice(0, 10)) {
    lines.push(`- ${timeLabel(item.captured_at)} ${item.file_path || item.file_name}`);
  }

  return lines.join('\n').slice(0, 9000);
}

function callOllama(prompt) {
  const payload = JSON.stringify({
    model: config.ollamaModel,
    prompt,
    stream: false,
    options: {
      temperature: 0.2,
      num_ctx: 8192
    }
  });

  const url = new URL('/api/generate', config.ollamaBaseUrl);
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: 120_000
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            const outer = JSON.parse(body);
            resolve({ ok: true, error: '', answer: String(outer.response || '').trim() });
          } catch (error) {
            resolve({ ok: false, error: error.message, answer: '' });
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: '银甲虫思考超时', answer: '' });
    });
    req.on('error', (error) => resolve({ ok: false, error: error.message, answer: '' }));
    req.write(payload);
    req.end();
  });
}

function timeLabel(dateLike) {
  const date = new Date(dateLike);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

module.exports = { askSilverBeetle };
