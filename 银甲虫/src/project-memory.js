const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const db = require('./db');
const { buildTaskBlocks } = require('./task-blocks');

const PROJECT_RULES = [
  {
    name: '银甲虫',
    keywords: ['银甲虫', 'dailyagent', 'daily agent', 'openclaw', 'hermes', 'openclaw-hermes', 'localhost:4788', 'codex', 'electron']
  },
  {
    name: '本地智能体',
    keywords: ['智能体', 'agent', '本地模型', 'ollama', '项目记忆', '上下文']
  },
  {
    name: '内容创作',
    keywords: ['内容', '图文', '视频', '发布', '脚本', '文案']
  },
  {
    name: '系统维护',
    keywords: ['控制台', '后台', '服务器', '配置', '账号管理']
  }
];

function buildProjectMemories(targetDate = new Date()) {
  const dayStart = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
  const nextDay = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  const samples = db
    .listActivitySince(dayStart.toISOString())
    .filter((item) => new Date(item.captured_at) < nextDay);
  const files = db
    .listFileEventsSince(dayStart.toISOString())
    .filter((item) => new Date(item.captured_at) < nextDay);
  const clipboard = db
    .listClipboardEventsSince(dayStart.toISOString())
    .filter((item) => new Date(item.captured_at) < nextDay);
  const insights = db
    .listInsightEventsSince(dayStart.toISOString())
    .filter((item) => new Date(item.captured_at) < nextDay);
  const blocks = buildTaskBlocks(samples, files, clipboard);

  const projects = new Map();
  for (const block of blocks) addBlockToProject(projects, block);
  for (const insight of insights) addInsightToProject(projects, insight);
  for (const file of files) addFileToProject(projects, file);

  const memories = [...projects.values()]
    .map(finalizeProject)
    .sort((a, b) => b.score - a.score);
  writeProjectMemories(memories, targetDate);
  return memories;
}

function addBlockToProject(projects, block) {
  const text = [
    block.appName,
    block.categoryLabel,
    block.summary,
    ...block.titles,
    ...block.domains,
    ...block.relatedFiles
  ].join(' ');
  const projectName = inferProjectName(text);
  const project = getProject(projects, projectName);
  project.score += Math.max(1, block.activeMinutes || 1);
  project.blocks.push({
    time: `${timeLabel(block.start)}-${timeLabel(block.end)}`,
    summary: block.summary,
    category: block.categoryLabel,
    app: block.appName,
    files: block.relatedFiles.slice(0, 4),
    domains: block.domains.slice(0, 4)
  });
}

function addInsightToProject(projects, insight) {
  const projectName = inferProjectName(`${insight.summary} ${insight.detail || ''}`);
  const project = getProject(projects, projectName);
  project.score += 1;
  project.insights.push({
    time: timeLabel(insight.captured_at),
    source: insight.source,
    summary: insight.summary
  });
}

function addFileToProject(projects, file) {
  const label = file.file_path || file.file_name || '';
  const projectName = inferProjectName(label);
  const project = getProject(projects, projectName);
  project.score += 0.5;
  project.files.add(label);
}

function inferProjectName(text) {
  const value = String(text || '').toLowerCase();
  for (const rule of PROJECT_RULES) {
    if (rule.keywords.some((keyword) => value.includes(String(keyword).toLowerCase()))) {
      return rule.name;
    }
  }
  if (value.includes('chrome') || value.includes('chatgpt') || value.includes('claude')) return '临时研究';
  return '未归档';
}

function getProject(projects, name) {
  if (!projects.has(name)) {
    projects.set(name, {
      name,
      score: 0,
      blocks: [],
      insights: [],
      files: new Set(),
      domains: new Set()
    });
  }
  return projects.get(name);
}

function finalizeProject(project) {
  for (const block of project.blocks) {
    block.files.forEach((item) => project.files.add(item));
    block.domains.forEach((item) => project.domains.add(item));
  }
  return {
    name: project.name,
    score: Math.round(project.score * 10) / 10,
    progress: summarizeProgress(project),
    nextActions: suggestNextActions(project),
    blocks: project.blocks.slice(-12),
    insights: project.insights.slice(0, 12),
    files: [...project.files].filter(Boolean).slice(0, 20),
    domains: [...project.domains].filter(Boolean).slice(0, 20)
  };
}

function summarizeProgress(project) {
  const latest = project.insights[0]?.summary || project.blocks[project.blocks.length - 1]?.summary;
  if (latest) return latest;
  return `${project.name} 今天有零散上下文，等待更多记录后会更清楚。`;
}

function suggestNextActions(project) {
  const actions = [];
  const latestBlock = project.blocks[project.blocks.length - 1];
  if (latestBlock) actions.push(`接着处理：${latestBlock.summary}`);
  if (project.files.size) actions.push('把相关文件整理成项目资料。');
  if (project.insights.length) actions.push('把上下文记忆沉淀成待办或复盘。');
  return actions.slice(0, 3);
}

function writeProjectMemories(projects, targetDate) {
  fs.mkdirSync(config.projectDir, { recursive: true });
  const dateKey = dateLabel(targetDate);
  for (const project of projects) {
    const projectDir = path.join(config.projectDir, safeFileName(project.name));
    const archiveDir = path.join(
      projectDir,
      String(targetDate.getFullYear()),
      String(targetDate.getMonth() + 1).padStart(2, '0')
    );
    fs.mkdirSync(archiveDir, { recursive: true });

    const jsonPath = path.join(projectDir, 'memory.json');
    const indexPath = path.join(projectDir, 'index.md');
    const archivePath = path.join(archiveDir, `${dateKey}.md`);
    const previous = readJson(jsonPath);
    const dailyArchive = renderDailyProjectArchive(project, dateKey);
    const merged = {
      name: project.name,
      updatedAt: new Date().toISOString(),
      days: mergeDays(previous?.days || [], dateKey, project).slice(-14)
    };
    fs.writeFileSync(jsonPath, JSON.stringify(merged, null, 2), 'utf8');
    fs.writeFileSync(indexPath, renderProjectIndex(merged), 'utf8');
    fs.writeFileSync(archivePath, dailyArchive, 'utf8');
  }
}

function mergeDays(days, dateKey, project) {
  const next = days.filter((item) => item.date !== dateKey);
  next.push({ date: dateKey, ...project });
  return next;
}

function renderProjectIndex(memory) {
  const lines = [`# ${memory.name}`, '', `更新时间：${memory.updatedAt}`, ''];
  const latest = memory.days[memory.days.length - 1];
  if (latest) {
    lines.push('## 当前进展');
    lines.push(`- ${latest.progress}`);
    lines.push('');
    lines.push('## 下一步');
    lines.push(...listOrEmpty(latest.nextActions));
    lines.push('');
    lines.push('## 最近上下文');
    lines.push(...listOrEmpty(latest.insights.map((item) => `${item.time} ${item.source}：${item.summary}`).slice(0, 10)));
    lines.push('');
    lines.push('## 今日推进');
    lines.push(...listOrEmpty(latest.blocks.map((item) => `${item.time} ${item.summary}`).slice(-10)));
    lines.push('');
    lines.push('## 相关文件');
    lines.push(...listOrEmpty(latest.files.slice(0, 10)));
    lines.push('');
  }
  lines.push('## 历史档案');
  for (const day of memory.days.slice().reverse()) {
    const date = new Date(`${day.date}T00:00:00`);
    const archivePath = `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${day.date}.md`;
    lines.push(`- [${day.date}](${archivePath})：${day.progress}`);
  }
  lines.push('');
  return lines.join('\n');
}

function renderDailyProjectArchive(project, dateKey) {
  const lines = [`# ${project.name} - ${dateKey}`, ''];
  lines.push('## 今天推进了什么');
  lines.push(...listOrEmpty(project.blocks.map((item) => `${item.time} ${item.summary}`).slice(-12)));
  lines.push('');
  lines.push('## 关键上下文');
  lines.push(...listOrEmpty(project.insights.map((item) => `${item.time} ${item.source}：${item.summary}`).slice(0, 12)));
  lines.push('');
  lines.push('## 相关资料');
  const materials = [
    ...project.files.map((item) => `文件：${item}`),
    ...project.domains.map((item) => `域名：${item}`)
  ];
  lines.push(...listOrEmpty(materials.slice(0, 20)));
  lines.push('');
  lines.push('## 下一步');
  lines.push(...listOrEmpty(project.nextActions));
  lines.push('');
  lines.push('## 结构化摘要');
  lines.push(`- 当前进展：${project.progress}`);
  lines.push(`- 归档分数：${project.score}`);
  lines.push('');
  return lines.join('\n');
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function listOrEmpty(items) {
  return items.length ? items.map((item) => `- ${item}`) : ['- 暂无'];
}

function safeFileName(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, '_');
}

function dateLabel(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function timeLabel(dateLike) {
  const date = new Date(dateLike);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

module.exports = { buildProjectMemories };
