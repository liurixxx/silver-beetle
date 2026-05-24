const http = require('node:http');
const config = require('./config');

function analyzeTaskBlock(block) {
  const prompt = buildPrompt(block);
  return callOllamaJson(prompt);
}

function buildPrompt(block) {
  return `你是本地个人活动分析器。只根据给出的本地记录判断，不要编造。
请输出严格 JSON，不要 Markdown，不要解释。

字段要求：
{
  "activity": "用户这段时间在做什么，10到30字",
  "project": "可能所属项目，不确定就写空字符串",
  "category": "做项目/聊天/查资料/思考/休息/娱乐/空闲/系统操作/未识别",
  "summary": "一句中文摘要，30到80字",
  "evidence": ["最多3条依据"],
  "confidence": 0.0到1.0,
  "next_action": "如果有自然后续动作就写一句，没有就写空字符串"
}

本地记录：
时间：${block.start} 到 ${block.end}
活跃时间：${block.activeMinutes}分钟
规则类型：${block.categoryLabel}
主要应用：${block.appName}
域名：${block.domains.join('、') || '无'}
窗口标题：${block.titles.join(' | ') || '无'}
相关文件：${block.relatedFiles.join(' | ') || '无'}
剪贴板类型：${block.relatedClipboard.join(' | ') || '无'}
可见文字/文档片段：${block.visibleText || '无'}
规则摘要：${block.summary || '无'}`;
}

function callOllamaJson(prompt) {
  const payload = JSON.stringify({
    model: config.ollamaModel,
    prompt,
    stream: false,
    options: {
      temperature: 0.2,
      num_ctx: 4096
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
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          try {
            const outer = JSON.parse(body);
            const inner = parseJsonFromText(outer.response || '');
            resolve(normalizeAnalysis(inner, null));
          } catch (error) {
            resolve(normalizeAnalysis(null, error.message));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve(normalizeAnalysis(null, 'Ollama 分析超时'));
    });
    req.on('error', (error) => {
      resolve(normalizeAnalysis(null, error.message));
    });
    req.write(payload);
    req.end();
  });
}

function parseJsonFromText(text) {
  const value = String(text || '').trim();
  try {
    return JSON.parse(value);
  } catch {
    const start = value.indexOf('{');
    const end = value.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(value.slice(start, end + 1));
    }
    throw new Error('Ollama 返回内容中没有 JSON');
  }
}

function normalizeAnalysis(value, error) {
  if (error || !value) {
    return {
      ok: false,
      error: error || 'Ollama 未返回有效 JSON',
      activity: '',
      project: '',
      category: '',
      summary: '',
      evidence: [],
      confidence: 0,
      nextAction: ''
    };
  }

  return {
    ok: true,
    error: '',
    activity: String(value.activity || ''),
    project: String(value.project || ''),
    category: String(value.category || ''),
    summary: String(value.summary || ''),
    evidence: Array.isArray(value.evidence) ? value.evidence.map(String).slice(0, 3) : [],
    confidence: Number(value.confidence || 0),
    nextAction: String(value.next_action || value.nextAction || '')
  };
}

module.exports = {
  analyzeTaskBlock,
  buildPrompt
};
