const http = require('node:http');
const config = require('./config');

function summarizePrivateText(text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 4000);
  if (!value) return Promise.resolve({ ok: false, summary: '', category: '', confidence: 0, error: '内容为空' });

  const prompt = [
    '你是本地私人助理。下面是用户刚复制到剪贴板的一段文字。',
    '不要复述原文，不要保存敏感细节，只总结这段文字大概是什么、用户可能要做什么。',
    '输出严格 JSON，不要 Markdown，不要解释。',
    '{"summary":"一句中文总结，最多60字","category":"做项目/聊天/查资料/思考/娱乐/系统操作/未识别","confidence":0到1}',
    '',
    `剪贴板文字：${value}`
  ].join('\n');

  return callOllamaJson(prompt);
}

function callOllamaJson(prompt) {
  const payload = JSON.stringify({
    model: config.ollamaModel,
    prompt,
    stream: false,
    options: {
      temperature: 0.1,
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
        timeout: 90_000
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            const outer = JSON.parse(body);
            const parsed = parseJsonFromText(outer.response || '');
            resolve({
              ok: true,
              error: '',
              summary: String(parsed.summary || '').slice(0, 120),
              category: String(parsed.category || '未识别'),
              confidence: Number(parsed.confidence || 0)
            });
          } catch (error) {
            resolve({ ok: false, error: error.message, summary: '', category: '', confidence: 0 });
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: '剪贴板总结超时', summary: '', category: '', confidence: 0 });
    });
    req.on('error', (error) => resolve({ ok: false, error: error.message, summary: '', category: '', confidence: 0 }));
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
    if (start >= 0 && end > start) return JSON.parse(value.slice(start, end + 1));
    throw new Error('Ollama 没有返回 JSON');
  }
}

module.exports = { summarizePrivateText };
