const http = require('node:http');
const WebSocket = require('ws');
const config = require('./config');

async function readChromeVisibleText(block) {
  if (!block.domains?.length) return null;
  const tabs = await getJson(`http://127.0.0.1:${config.chromeDebugPort}/json`);
  if (!Array.isArray(tabs)) return null;

  const tab = findMatchingTab(tabs, block);
  if (!tab?.webSocketDebuggerUrl) return null;
  const bodyText = await readBodyText(tab.webSocketDebuggerUrl);

  return {
    title: tab.title || '',
    urlHost: safeHost(tab.url || ''),
    text: `Chrome 页面：${tab.title || ''}\n域名：${safeHost(tab.url || '')}\n正文：${bodyText || '未读取到正文'}`.trim(),
    note: bodyText ? '已通过 Chrome 调试端口读取页面正文。' : 'Chrome 调试端口可用，但未读取到正文。'
  };
}

function findMatchingTab(tabs, block) {
  const domains = new Set(block.domains || []);
  return tabs.find((tab) => domains.has(safeHost(tab.url || ''))) ||
    tabs.find((tab) => block.titles?.some((title) => title && tab.title && tab.title.includes(stripChromeSuffix(title))));
}

function getJson(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 1500 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

function readBodyText(webSocketUrl) {
  return new Promise((resolve) => {
    const ws = new WebSocket(webSocketUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      resolve('');
    }, 3000);

    ws.on('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: {
          expression: "document.body ? document.body.innerText.slice(0, 5000) : ''",
          returnByValue: true
        }
      }));
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.id === 1) {
          clearTimeout(timer);
          ws.close();
          resolve(String(msg.result?.result?.value || '').replace(/\s+/g, ' ').trim().slice(0, 3000));
        }
      } catch {
        clearTimeout(timer);
        try { ws.close(); } catch {}
        resolve('');
      }
    });

    ws.on('error', () => {
      clearTimeout(timer);
      resolve('');
    });
  });
}

function safeHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function stripChromeSuffix(title) {
  return String(title || '').replace(/\s*-\s*Google Chrome$/i, '').trim();
}

module.exports = { readChromeVisibleText };
