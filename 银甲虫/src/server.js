const http = require('node:http');
const fs = require('node:fs');
const db = require('./db');
const config = require('./config');
const { setPaused } = require('./collector');
const { buildTaskBlocks } = require('./task-blocks');
const { analyzeTaskBlock } = require('./ollama');
const { analyzeTaskBlocks } = require('./task-analysis');
const { enrichTaskBlockContext } = require('./context-reader');
const { analyzeCurrentScreen } = require('./vision');
const { askSilverBeetle } = require('./assistant');
const { buildProjectMemories } = require('./project-memory');

function json(res, payload) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function html(res, body) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(body);
}

function sinceTodayIso() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

function startServer(state, reportService) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${config.port}`);

    if (url.pathname === '/') {
      html(res, dashboardHtml());
      return;
    }

    if (url.pathname === '/api/status') {
      json(res, {
        active: state.active,
        paused: state.paused,
        sampleIntervalSeconds: config.sampleIntervalMs / 1000,
        screenInsightIntervalSeconds: config.screenInsightIntervalMs / 1000,
        clickInsightCooldownSeconds: config.clickInsightCooldownMs / 1000,
        reportTime: '00:30',
        reportDir: config.reportDir,
        desktopDir: config.desktopDir,
        lastSample: state.lastSample,
        lastFileEvents: state.lastFileEvents,
        lastClipboardEvent: state.lastClipboardEvent
      });
      return;
    }

    if (url.pathname === '/api/pause' && req.method === 'POST') {
      setPaused(state, true);
      json(res, { active: state.active, paused: state.paused });
      return;
    }

    if (url.pathname === '/api/resume' && req.method === 'POST') {
      setPaused(state, false);
      json(res, { active: state.active, paused: state.paused });
      return;
    }

    if (url.pathname === '/api/toggle-pause' && req.method === 'POST') {
      setPaused(state, !state.paused);
      json(res, { active: state.active, paused: state.paused });
      return;
    }

    if (url.pathname === '/api/ask' && req.method === 'POST') {
      readJsonBody(req).then((body) => askSilverBeetle(body.question)).then((result) => json(res, result));
      return;
    }

    if (url.pathname === '/api/today') {
      const activity = db.listActivitySince(sinceTodayIso()).slice(-500);
      const files = db.listFileEventsSince(sinceTodayIso()).slice(0, 100);
      const clipboard = db.listClipboardEventsSince(sinceTodayIso()).slice(0, 100);
      const insights = db.listInsightEventsSince(sinceTodayIso()).slice(0, 100);
      const taskBlocks = buildTaskBlocks(activity, files, clipboard).slice(-50).map(withAnalysis);
      json(res, {
        activity,
        files,
        clipboard,
        insights,
        taskBlocks,
        reports: db.listReports()
      });
      return;
    }

    if (url.pathname === '/api/projects') {
      json(res, { projects: buildProjectMemories(new Date()) });
      return;
    }

    if (url.pathname === '/api/analyze-latest-task-block' && req.method === 'POST') {
      analyzeLatestTaskBlock().then((result) => json(res, result));
      return;
    }

    if (url.pathname === '/api/analyze-task-blocks' && req.method === 'POST') {
      analyzeTodayTaskBlocks().then((result) => json(res, result));
      return;
    }

    if (url.pathname === '/api/analyze-screen' && req.method === 'POST') {
      analyzeCurrentScreen().then((result) => json(res, result));
      return;
    }

    if (url.pathname === '/api/chrome-readable-status') {
      getChromeReadableStatus().then((result) => json(res, result));
      return;
    }

    if (url.pathname === '/api/generate-report' && req.method === 'POST') {
      Promise.resolve(reportService.generateNow()).then((result) => json(res, result));
      return;
    }

    if (url.pathname === '/api/report') {
      const filePath = url.searchParams.get('path');
      if (!filePath || !fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(fs.readFileSync(filePath, 'utf8'));
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  server.listen(config.port, '127.0.0.1');
  return server;
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 20_000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function getChromeReadableStatus() {
  return new Promise((resolve) => {
    http.get(`http://127.0.0.1:${config.chromeDebugPort}/json`, { timeout: 1500 }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          const tabs = JSON.parse(body);
          resolve({ ok: Array.isArray(tabs), tabs: Array.isArray(tabs) ? tabs.length : 0 });
        } catch {
          resolve({ ok: false, tabs: 0 });
        }
      });
    }).on('error', () => resolve({ ok: false, tabs: 0 }));
  });
}

function withAnalysis(block) {
  const cached = db.getTaskBlockAnalysis(block.key);
  return cached ? { ...block, analysis: cached.analysis, analysisModel: cached.model } : block;
}

async function analyzeLatestTaskBlock() {
  const activity = db.listActivitySince(sinceTodayIso());
  const files = db.listFileEventsSince(sinceTodayIso());
  const clipboard = db.listClipboardEventsSince(sinceTodayIso());
  const blocks = buildTaskBlocks(activity, files, clipboard);
  const block = blocks[blocks.length - 1];
  if (!block) return { ok: false, error: '暂无任务块' };

  const analysis = await analyzeTaskBlock(await enrichTaskBlockContext(block, { includeVision: true }));
  if (analysis.ok) {
    db.saveTaskBlockAnalysis(block.key, config.ollamaModel, analysis);
  }
  return { ok: analysis.ok, error: analysis.error, block: { ...block, analysis, analysisModel: config.ollamaModel } };
}

async function analyzeTodayTaskBlocks() {
  const activity = db.listActivitySince(sinceTodayIso());
  const files = db.listFileEventsSince(sinceTodayIso());
  const clipboard = db.listClipboardEventsSince(sinceTodayIso());
  const blocks = buildTaskBlocks(activity, files, clipboard);
  return analyzeTaskBlocks(blocks, { limit: 12 });
}

function dashboardHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>银甲虫</title>
  <style>
    :root { color-scheme: light; font-family: "Segoe UI", Arial, sans-serif; }
    body { margin: 0; background: #f6f7f9; color: #1f2937; }
    header { background: #ffffff; border-bottom: 1px solid #e5e7eb; padding: 16px 24px; display: flex; justify-content: space-between; align-items: center; }
    h1 { font-size: 20px; margin: 0; }
    main { max-width: 1180px; margin: 0 auto; padding: 24px; display: grid; gap: 18px; grid-template-columns: repeat(12, 1fr); }
    section { background: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; }
    h2 { font-size: 15px; margin: 0 0 12px; }
    button { border: 1px solid #d1d5db; background: #fff; border-radius: 6px; padding: 8px 10px; cursor: pointer; }
    textarea { width: 100%; min-height: 78px; box-sizing: border-box; resize: vertical; border: 1px solid #d1d5db; border-radius: 6px; padding: 10px; font: inherit; }
    .wide { grid-column: span 8; }
    .side { grid-column: span 4; }
    .full { grid-column: 1 / -1; }
    .muted { color: #6b7280; }
    .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .answer { margin-top: 12px; padding: 12px; background: #f9fafb; border: 1px solid #eef0f3; border-radius: 6px; white-space: pre-wrap; line-height: 1.6; }
    .contextList { display: grid; gap: 10px; }
    .contextItem { padding: 10px; border: 1px solid #eef0f3; border-radius: 6px; background: #fbfdff; }
    .contextItem strong { display: block; margin-bottom: 4px; }
    .projectGrid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
    .projectCard { border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px; background: #ffffff; }
    .projectCard h3 { margin: 0 0 8px; font-size: 15px; }
    .projectCard p { margin: 0 0 8px; color: #374151; line-height: 1.5; }
    .projectCard ul { padding-left: 18px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { border-bottom: 1px solid #eef0f3; padding: 8px; text-align: left; vertical-align: top; }
    th:last-child, td:last-child { text-align: right; }
    svg { max-width: 100%; display: block; }
    ul { margin: 0; padding-left: 18px; }
    li { margin: 6px 0; }
    code { background: #f3f4f6; padding: 2px 4px; border-radius: 4px; }
    .chartGrid { display: grid; grid-template-columns: 220px 1fr; gap: 16px; align-items: center; }
    .legend { display: grid; gap: 7px; font-size: 13px; }
    .legendItem { display: grid; grid-template-columns: 12px 1fr auto; gap: 8px; align-items: center; }
    .swatch { width: 12px; height: 12px; border-radius: 3px; }
    .minuteChart { border: 1px solid #e5e7eb; border-radius: 6px; overflow: hidden; background: #f9fafb; }
    .minuteBars { display: grid; grid-template-columns: repeat(1440, minmax(1px, 1fr)); height: 48px; }
    .minuteBar { min-width: 1px; }
    .timeTicks { display: flex; justify-content: space-between; padding: 6px 8px; font-size: 12px; color: #6b7280; border-top: 1px solid #e5e7eb; }
    .minuteDetail { margin-top: 10px; font-size: 13px; color: #374151; }
    @media (max-width: 850px) { .wide, .side { grid-column: 1 / -1; } header { align-items: flex-start; flex-direction: column; gap: 10px; } }
    @media (max-width: 850px) { .chartGrid { grid-template-columns: 1fr; } .minuteBars { height: 36px; } }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>银甲虫</h1>
      <div class="muted" id="status">加载中...</div>
    </div>
    <div class="row">
      <button id="pauseButton" onclick="togglePause()">暂停采集</button>
      <button onclick="generateReport()">立即生成日报</button>
      <button onclick="analyzeLatestTaskBlock()">分析最新任务块</button>
      <button onclick="analyzeTaskBlocks()">批量分析任务块</button>
      <button onclick="checkReadableChrome()">检测可读取Chrome</button>
      <button onclick="loadData()">刷新</button>
    </div>
  </header>
  <main>
    <section class="wide">
      <h2>问银甲虫</h2>
      <textarea id="questionInput" placeholder="比如：我刚才在忙什么？这个项目下一步是什么？帮我整理成待办。"></textarea>
      <div class="row" style="margin-top:10px">
        <button onclick="askAssistant()">提问</button>
        <button onclick="quickAsk('我刚才在忙什么？')">刚才在忙什么</button>
        <button onclick="quickAsk('我今天主要推进了什么？下一步是什么？')">今天推进了什么</button>
        <button onclick="quickAsk('把我最近的上下文整理成待办。')">整理待办</button>
      </div>
      <div class="answer" id="assistantAnswer">我会根据今天的本地上下文回答，不上传数据。</div>
    </section>
    <section class="side">
      <h2>当前接力</h2>
      <div class="contextList" id="handoff"></div>
    </section>
    <section class="full">
      <h2>项目记忆</h2>
      <div class="projectGrid" id="projects"></div>
    </section>
    <section class="wide">
      <h2>今日推进</h2>
      <table><thead><tr><th>时间</th><th>方向</th><th>应用</th><th>片段</th><th>摘要</th></tr></thead><tbody id="taskBlocks"></tbody></table>
    </section>
    <section class="side">
      <h2>上下文记忆</h2>
      <ul id="insights"></ul>
    </section>
    <section class="side">
      <h2>注意力分布</h2>
      <div class="chartGrid">
        <svg id="pieChart" width="220" height="220" viewBox="0 0 220 220" aria-label="注意力分布图"></svg>
        <div class="legend" id="pieLegend"></div>
      </div>
    </section>
    <section class="full">
      <h2>今天脉络</h2>
      <div class="minuteChart">
        <div class="minuteBars" id="minuteBars"></div>
        <div class="timeTicks"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>
      </div>
      <div class="minuteDetail" id="minuteDetail">鼠标放到色块上查看当时上下文</div>
    </section>
    <section class="wide">
      <h2>原始时间线</h2>
      <table><thead><tr><th>时间</th><th>应用</th><th>活动</th><th>状态</th><th>域名</th><th>窗口标题</th></tr></thead><tbody id="timeline"></tbody></table>
    </section>
    <section class="side">
      <h2>应用背景</h2>
      <table><thead><tr><th>应用</th><th>分钟</th></tr></thead><tbody id="apps"></tbody></table>
    </section>
    <section class="side">
      <h2>状态分布</h2>
      <table><thead><tr><th>类型</th><th>分钟</th></tr></thead><tbody id="categories"></tbody></table>
    </section>
    <section class="side">
      <h2>最近文件活动</h2>
      <ul id="files"></ul>
    </section>
    <section class="side">
      <h2>剪贴板类型</h2>
      <ul id="clipboard"></ul>
    </section>
    <section class="wide">
      <h2>每日接力文档</h2>
      <ul id="reports"></ul>
    </section>
  </main>
  <script>
    const fmt = (iso) => new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

    async function loadData() {
      const [status, today] = await Promise.all([
        fetch('/api/status').then(r => r.json()),
        fetch('/api/today').then(r => r.json())
      ]);
      const projects = await fetch('/api/projects').then(r => r.json()).catch(() => ({ projects: [] }));
      document.getElementById('status').textContent = status.paused
        ? '已暂停 · 仍读取当前窗口，但不保存记录'
        : status.active
        ? '运行中 · 每 ' + status.sampleIntervalSeconds + ' 秒采集 · 日报 ' + status.reportTime + ' 生成'
        : '未运行';
      document.getElementById('pauseButton').textContent = status.paused ? '继续采集' : '暂停采集';

      renderHandoff(today);
      renderProjects(projects.projects || []);

      document.getElementById('taskBlocks').innerHTML = today.taskBlocks.slice().reverse().map(item =>
        '<tr><td>' + fmt(item.start) + '-' + fmt(item.end) + '</td><td>' + escapeHtml(item.analysis?.category || item.categoryLabel) + '</td><td>' + escapeHtml(item.appName) + '</td><td>' + item.activeMinutes + '分钟</td><td>' + escapeHtml(item.analysis?.summary || item.summary || '') + '</td></tr>'
      ).join('') || '<tr><td colspan="5" class="muted">暂无任务块</td></tr>';

      document.getElementById('insights').innerHTML = today.insights.slice(0, 12).map(item =>
        '<li>' + fmt(item.captured_at) + ' 【' + escapeHtml(item.source) + '】' + escapeHtml(item.summary) + '</li>'
      ).join('') || '<li class="muted">暂无上下文记忆</li>';

      renderActivityCharts(today.activity);

      const timeline = document.getElementById('timeline');
      timeline.innerHTML = today.activity.slice(-120).reverse().map(item =>
        '<tr><td>' + fmt(item.captured_at) + '</td><td>' + escapeHtml(item.app_name) + '</td><td>' + escapeHtml(item.category_label || '未识别') + '</td><td>' + escapeHtml(activityLabel(item.idle_seconds)) + '</td><td>' + escapeHtml(item.browser_domain || '') + '</td><td>' + escapeHtml(item.window_title || '') + '</td></tr>'
      ).join('') || '<tr><td colspan="6" class="muted">暂无数据</td></tr>';

      const appMinutes = new Map();
      today.activity
        .filter(item => Number(item.idle_seconds || 0) < 300)
        .forEach(item => appMinutes.set(item.app_name, (appMinutes.get(item.app_name) || 0) + 0.5));
      document.getElementById('apps').innerHTML = [...appMinutes.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([name, minutes]) => '<tr><td>' + escapeHtml(name) + '</td><td>' + Math.round(minutes) + '</td></tr>')
        .join('') || '<tr><td colspan="2" class="muted">暂无数据</td></tr>';

      const categoryMinutes = new Map();
      today.activity
        .filter(item => Number(item.idle_seconds || 0) < 300)
        .forEach(item => {
          const label = item.category_label || '未识别';
          categoryMinutes.set(label, (categoryMinutes.get(label) || 0) + 0.5);
        });
      document.getElementById('categories').innerHTML = [...categoryMinutes.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([name, minutes]) => '<tr><td>' + escapeHtml(name) + '</td><td>' + Math.round(minutes) + '</td></tr>')
        .join('') || '<tr><td colspan="2" class="muted">暂无数据</td></tr>';

      document.getElementById('files').innerHTML = today.files.slice(0, 20).map(item =>
        '<li>' + fmt(item.captured_at) + ' ' + escapeHtml(item.file_path || item.file_name) + '</li>'
      ).join('') || '<li class="muted">暂无数据</li>';

      document.getElementById('clipboard').innerHTML = today.clipboard.slice(0, 20).map(item =>
        '<li>' + fmt(item.captured_at) + ' ' + escapeHtml(clipboardTypeLabel(item.clipboard_type)) + formatClipboardDetail(item.detail) + '</li>'
      ).join('') || '<li class="muted">暂无数据</li>';

      document.getElementById('reports').innerHTML = today.reports.map(item =>
        '<li><a href="/api/report?path=' + encodeURIComponent(item.file_path) + '" target="_blank">' + escapeHtml(item.report_date) + '</a> <span class="muted"><code>' + escapeHtml(item.file_path) + '</code></span></li>'
      ).join('') || '<li class="muted">暂无日报</li>';
    }

    async function generateReport() {
      await fetch('/api/generate-report', { method: 'POST' });
      await loadData();
    }

    async function analyzeLatestTaskBlock() {
      await fetch('/api/analyze-latest-task-block', { method: 'POST' });
      await loadData();
    }

    async function analyzeTaskBlocks() {
      await fetch('/api/analyze-task-blocks', { method: 'POST' });
      await loadData();
    }

    async function checkReadableChrome() {
      const result = await fetch('/api/chrome-readable-status').then(r => r.json());
      alert(result.ok ? '可读取 Chrome 已开启，标签页数量：' + result.tabs : '可读取 Chrome 未开启，请从托盘菜单打开');
    }

    async function togglePause() {
      await fetch('/api/toggle-pause', { method: 'POST' });
      await loadData();
    }

    async function askAssistant() {
      const input = document.getElementById('questionInput');
      const answer = document.getElementById('assistantAnswer');
      const question = input.value.trim();
      if (!question) return;
      answer.textContent = '银甲虫正在整理今天的上下文...';
      const result = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question })
      }).then(r => r.json()).catch(error => ({ ok: false, error: error.message }));
      answer.textContent = result.ok ? result.answer : ('没有答出来：' + (result.error || '未知错误'));
    }

    function quickAsk(question) {
      document.getElementById('questionInput').value = question;
      askAssistant();
    }

    function renderHandoff(today) {
      const box = document.getElementById('handoff');
      const latestBlock = today.taskBlocks[today.taskBlocks.length - 1];
      const latestInsight = today.insights[0];
      const latestFile = today.files[0];
      const items = [];
      if (latestBlock) {
        items.push(['正在推进', latestBlock.analysis?.summary || latestBlock.summary || '暂无明确上下文']);
      }
      if (latestInsight) {
        items.push(['最近记忆', latestInsight.summary]);
      }
      if (latestFile) {
        items.push(['相关文件', latestFile.file_path || latestFile.file_name]);
      }
      box.innerHTML = items.map(([title, body]) =>
        '<div class="contextItem"><strong>' + escapeHtml(title) + '</strong><span>' + escapeHtml(body) + '</span></div>'
      ).join('') || '<div class="muted">继续使用一会儿后，这里会出现可接力的上下文。</div>';
    }

    function renderProjects(projects) {
      const box = document.getElementById('projects');
      const visible = projects.filter(item => item.name !== '未归档').slice(0, 6);
      box.innerHTML = visible.map(project =>
        '<div class="projectCard">' +
          '<h3>' + escapeHtml(project.name) + '</h3>' +
          '<p>' + escapeHtml(project.progress || '等待更多上下文') + '</p>' +
          '<strong>下一步</strong>' +
          '<ul>' + (project.nextActions || []).slice(0, 3).map(item => '<li>' + escapeHtml(item) + '</li>').join('') + '</ul>' +
          '<div class="muted">相关文件 ' + (project.files || []).length + ' 个，相关域名 ' + (project.domains || []).length + ' 个</div>' +
        '</div>'
      ).join('') || '<div class="muted">继续使用一会儿后，这里会自动形成项目记忆。</div>';
    }

    function escapeHtml(value) {
      return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
    }

    function clipboardTypeLabel(type) {
      return ({ text: '文本', image: '图片', file: '文件', empty: '空', unknown: '未知' })[type] || type;
    }

    function formatClipboardDetail(detail) {
      return detail ? '（' + escapeHtml(detail) + '）' : '';
    }

    function activityLabel(idleSeconds) {
      const seconds = Number(idleSeconds || 0);
      if (seconds >= 300) return '可能离开';
      if (seconds >= 60) return '低活跃';
      return '活跃';
    }

    function renderActivityCharts(activity) {
      const rows = activity.filter(item => Number(item.idle_seconds || 0) < 300);
      const totals = new Map();
      rows.forEach(item => {
        const label = item.category_label || '未识别';
        totals.set(label, (totals.get(label) || 0) + 0.5);
      });
      const items = [...totals.entries()]
        .map(([label, minutes]) => ({ label, minutes }))
        .filter(item => item.minutes > 0)
        .sort((a, b) => b.minutes - a.minutes);
      renderPie(items);
      renderMinuteTimeline(activity);
    }

    function renderPie(items) {
      const svg = document.getElementById('pieChart');
      const legend = document.getElementById('pieLegend');
      const total = items.reduce((sum, item) => sum + item.minutes, 0);
      if (!total) {
        svg.innerHTML = '<text x="110" y="112" text-anchor="middle" fill="#6b7280" font-size="13">暂无数据</text>';
        legend.innerHTML = '<div class="muted">暂无数据</div>';
        return;
      }

      let start = -90;
      const slices = [];
      for (const item of items) {
        const angle = item.minutes / total * 360;
        const end = start + angle;
        slices.push('<path d="' + describeArc(110, 110, 86, start, end) + '" fill="' + colorFor(item.label) + '"><title>' + escapeHtml(item.label) + '：' + Math.round(item.minutes) + '分钟</title></path>');
        start = end;
      }
      svg.innerHTML = slices.join('') + '<circle cx="110" cy="110" r="48" fill="#fff"></circle><text x="110" y="105" text-anchor="middle" fill="#111827" font-size="20">' + Math.round(total) + '</text><text x="110" y="126" text-anchor="middle" fill="#6b7280" font-size="12">活跃分钟</text>';
      legend.innerHTML = items.slice(0, 8).map(item =>
        '<div class="legendItem"><span class="swatch" style="background:' + colorFor(item.label) + '"></span><span>' + escapeHtml(item.label) + '</span><strong>' + Math.round(item.minutes) + '分</strong></div>'
      ).join('');
    }

    function renderMinuteTimeline(activity) {
      const bars = document.getElementById('minuteBars');
      const detail = document.getElementById('minuteDetail');
      const minutes = Array.from({ length: 1440 }, () => null);
      for (const item of activity) {
        const date = new Date(item.captured_at);
        const index = date.getHours() * 60 + date.getMinutes();
        if (index < 0 || index >= minutes.length) continue;
        minutes[index] = {
          label: Number(item.idle_seconds || 0) >= 300 ? '可能离开' : (item.category_label || '未识别'),
          app: item.app_name || '',
          title: item.window_title || '',
          time: String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
        };
      }
      bars.innerHTML = minutes.map((item, index) => {
        const label = item?.label || '无记录';
        const title = item ? item.time + ' ' + label + ' ' + item.app + ' ' + item.title : minuteLabel(index) + ' 无记录';
        return '<span class="minuteBar" data-index="' + index + '" style="background:' + colorFor(label) + '" title="' + escapeHtml(title) + '"></span>';
      }).join('');
      bars.onmousemove = (event) => {
        const target = event.target.closest('.minuteBar');
        if (!target) return;
        const item = minutes[Number(target.dataset.index)];
        detail.textContent = item ? item.time + ' · ' + item.label + ' · ' + item.app + (item.title ? ' · ' + item.title : '') : minuteLabel(Number(target.dataset.index)) + ' · 无记录';
      };
    }

    function describeArc(cx, cy, r, startAngle, endAngle) {
      const start = polarToCartesian(cx, cy, r, endAngle);
      const end = polarToCartesian(cx, cy, r, startAngle);
      const largeArcFlag = endAngle - startAngle <= 180 ? '0' : '1';
      return ['M', cx, cy, 'L', start.x, start.y, 'A', r, r, 0, largeArcFlag, 0, end.x, end.y, 'Z'].join(' ');
    }

    function polarToCartesian(cx, cy, r, angle) {
      const radians = angle * Math.PI / 180;
      return { x: cx + r * Math.cos(radians), y: cy + r * Math.sin(radians) };
    }

    function minuteLabel(index) {
      return String(Math.floor(index / 60)).padStart(2, '0') + ':' + String(index % 60).padStart(2, '0');
    }

    function colorFor(label) {
      const colors = {
        '做项目': '#2563eb',
        '聊天': '#16a34a',
        '查资料': '#0891b2',
        '思考': '#7c3aed',
        '休息/娱乐': '#f97316',
        '娱乐': '#f97316',
        '空闲': '#9ca3af',
        '可能离开': '#d1d5db',
        '系统操作': '#64748b',
        '未识别': '#a855f7',
        '无记录': '#f3f4f6'
      };
      return colors[label] || '#0f766e';
    }

    loadData();
    setInterval(loadData, 30000);
  </script>
</body>
</html>`;
}

module.exports = { startServer };
