const http = require('node:http');
const config = require('./config');

let screenshotProvider = null;
let lastVision = null;
let lastVisionAt = 0;
const visionTtlMs = 3 * 60 * 1000;

function setScreenshotProvider(provider) {
  screenshotProvider = provider;
}

async function analyzeCurrentScreen(options = {}) {
  if (!screenshotProvider) {
    return { ok: false, error: '截图能力未初始化', summary: '' };
  }

  if (!options.force && lastVision && Date.now() - lastVisionAt < visionTtlMs) {
    return lastVision;
  }

  const base64 = await screenshotProvider();
  if (!base64) {
    return { ok: false, error: '截图失败', summary: '' };
  }

  const result = await callVisionModel(base64);
  if (result.ok) {
    lastVision = result;
    lastVisionAt = Date.now();
  }
  return result;
}

function callVisionModel(base64Image) {
  const prompt = [
    'Look at this computer screenshot.',
    'Read the visible text in the main active windows and infer what the user is doing.',
    'Do not invent content that is not visible.',
    'Answer in simplified Chinese, within 120 Chinese characters.'
  ].join('\n');
  const payload = JSON.stringify({
    model: config.ollamaVisionModel,
    messages: [
      {
        role: 'user',
        content: prompt,
        images: [base64Image]
      }
    ],
    stream: false,
    options: {
      temperature: 0.1
    }
  });

  const url = new URL('/api/chat', config.ollamaBaseUrl);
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
        timeout: 180_000
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            const outer = JSON.parse(body);
            const response = outer.message?.content || outer.response || '';
            const parsed = parseJsonFromText(response);
            resolve(normalizeVision(parsed, null, response));
          } catch (error) {
            try {
              const outer = JSON.parse(body);
              resolve(normalizeVision(null, null, outer.message?.content || outer.response || ''));
            } catch {
              resolve(normalizeVision(null, error.message, ''));
            }
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(normalizeVision(null, '视觉模型分析超时'));
    });
    req.on('error', (error) => resolve(normalizeVision(null, error.message)));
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
    throw new Error('视觉模型没有返回 JSON');
  }
}

function normalizeVision(value, error, fallbackText = '') {
  if (error) {
    return { ok: false, error: error || '视觉模型返回无效', summary: '', visibleText: [], activity: '', confidence: 0 };
  }
  if (!value) {
    const summary = String(fallbackText || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!summary || summary.includes('<|im_') || summary.includes('addCriterion')) {
      return { ok: false, error: '视觉模型返回内容无效', summary: '', visibleText: [], activity: '未识别', confidence: 0 };
    }
    return { ok: true, error: '', summary, visibleText: [], activity: '未识别', confidence: 0.4 };
  }
  return {
    ok: true,
    error: '',
    summary: String(value.summary || '').slice(0, 300),
    visibleText: Array.isArray(value.visible_text)
      ? value.visible_text.map(String).filter((item) => item && item !== '最多5条可见文字').slice(0, 8)
      : [],
    activity: String(value.activity || ''),
    confidence: Number(value.confidence || 0)
  };
}

module.exports = {
  setScreenshotProvider,
  analyzeCurrentScreen
};
