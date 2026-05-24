const CATEGORY_LABELS = {
  project: '做项目',
  chat: '聊天',
  research: '查资料',
  thinking: '思考',
  leisure: '休息/娱乐',
  idle: '空闲',
  system: '系统操作',
  unknown: '未识别'
};

function classifyActivity(sample) {
  const app = String(sample.appName || sample.app_name || '').toLowerCase();
  const title = String(sample.windowTitle || sample.window_title || '').toLowerCase();
  const domain = String(sample.browserDomain || sample.browser_domain || '').toLowerCase();
  const idleSeconds = Number(sample.idleSeconds || sample.idle_seconds || 0);
  const text = `${app} ${title} ${domain}`;

  if (idleSeconds >= 300) return result('idle', 0.95, '超过5分钟无输入');

  if (includesAny(app, ['weixin', 'wechat', 'qq', 'tim', 'telegram', 'discord', 'feishu', 'lark', 'dingtalk'])) {
    return result('chat', 0.9, '聊天应用');
  }

  if (includesAny(app, ['code', 'cursor', 'codex', 'git', 'terminal', 'powershell', 'cmd', 'node', 'electron']) ||
      includesAny(domain, ['github.com', 'gitlab.com']) ||
      includesAny(text, ['代码', '项目', '开发', 'api', 'github', 'npm', 'electron', 'node.js', 'sqlite'])) {
    return result('project', 0.8, '开发或项目工具');
  }

  if (includesAny(domain, ['gemini.google.com', 'chatgpt.com', 'openai.com', 'claude.ai', 'perplexity.ai']) ||
      includesAny(text, ['chatgpt', 'gemini', 'claude', 'openai'])) {
    return result('thinking', 0.72, 'AI问答或思考辅助');
  }

  if (includesAny(domain, ['google.com', 'baidu.com', 'bing.com', 'zhihu.com', 'wikipedia.org']) ||
      includesAny(text, ['搜索', '查询', '指南', '教程', '文档', '资料'])) {
    return result('research', 0.72, '搜索或资料页面');
  }

  if (includesAny(domain, ['bilibili.com', 'douyin.com', 'youtube.com', 'iqiyi.com', 'youku.com']) ||
      includesAny(text, ['bilibili', '抖音', '视频', '游戏', 'steam', '娱乐'])) {
    return result('leisure', 0.78, '娱乐网站或视频内容');
  }

  if (includesAny(app, ['explorer', 'notepad', 'notepad++']) || includesAny(title, ['program manager'])) {
    return result('system', 0.6, '文件或系统操作');
  }

  if (idleSeconds >= 60) return result('thinking', 0.45, '低活跃，可能在思考或阅读');
  return result('unknown', 0.3, '没有匹配到明确规则');
}

function result(category, confidence, reason) {
  return {
    category,
    categoryLabel: CATEGORY_LABELS[category] || category,
    confidence,
    reason
  };
}

function includesAny(value, needles) {
  return needles.some((needle) => value.includes(needle));
}

module.exports = {
  CATEGORY_LABELS,
  classifyActivity
};
