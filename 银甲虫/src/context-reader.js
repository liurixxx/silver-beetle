const fs = require('node:fs');
const path = require('node:path');
const { readChromeVisibleText } = require('./chrome-reader');
const { readActiveOfficeDocuments } = require('./office-reader');
const { analyzeCurrentScreen } = require('./vision');

const textExtensions = new Set(['.txt', '.md', '.json', '.csv', '.log']);

async function enrichTaskBlockContext(block, options = {}) {
  const documentPaths = [
    ...block.relatedFiles,
    ...findDocumentsFromTitles(block.titles)
  ];
  const officeContexts = await readActiveOfficeDocuments();
  const fileContexts = unique(documentPaths)
    .map(readDocumentContext)
    .filter(Boolean)
  const documentContexts = uniqueDocumentContexts([...officeContexts, ...fileContexts]).slice(0, 3);
  const chromeContext = await readChromeVisibleText(block);
  const visionContext = options.includeVision ? await analyzeCurrentScreen() : null;

  return {
    ...block,
    visibleText: buildVisibleText(block, documentContexts, chromeContext, visionContext),
    documentContexts,
    chromeContext,
    visionContext
  };
}

function findDocumentsFromTitles(titles) {
  const names = [];
  for (const title of titles || []) {
    const match = String(title).match(/([^\\/:*?"<>|]+\.(?:docx|txt|md|json|csv|log))/i);
    if (match) names.push(match[1].trim());
  }
  if (!names.length) return [];

  const roots = [require('./config').desktopDir, require('node:os').homedir()];
  const found = [];
  for (const root of roots) {
    for (const name of names) {
      const direct = path.join(root, name);
      if (fs.existsSync(direct)) found.push(direct);
      found.push(...findRecentFilesByName(root, name, 2));
    }
  }
  return found;
}

function findRecentFilesByName(root, fileName, maxDepth, depth = 0) {
  const found = [];
  if (depth > maxDepth) return found;
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === fileName.toLowerCase()) {
      found.push(fullPath);
    } else if (entry.isDirectory() && !shouldSkipDirectory(entry.name)) {
      found.push(...findRecentFilesByName(fullPath, fileName, maxDepth, depth + 1));
      if (found.length >= 5) return found;
    }
  }
  return found;
}

function shouldSkipDirectory(name) {
  return ['AppData', 'node_modules', '.git'].includes(name);
}

function buildVisibleText(block, documentContexts, chromeContext, visionContext) {
  const parts = [];
  if (block.titles.length) {
    parts.push(`窗口标题：${block.titles.join(' | ')}`);
  }
  if (block.domains.length) {
    parts.push(`网页域名：${block.domains.join('、')}`);
  }
  for (const item of documentContexts) {
    parts.push(`文档 ${item.fileName}：${item.text}`);
  }
  if (chromeContext?.text) {
    parts.push(chromeContext.text);
  }
  if (visionContext?.ok) {
    parts.push(`屏幕视觉摘要：${visionContext.summary}`);
    if (visionContext.visibleText.length) {
      parts.push(`屏幕可见文字：${visionContext.visibleText.join(' | ')}`);
    }
  }
  return parts.join('\n').slice(0, 4000);
}

function readDocumentContext(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return null;

    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.docx') return readDocxContext(filePath);
    if (!textExtensions.has(ext)) return null;

    const text = fs.readFileSync(filePath, 'utf8').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    return {
      filePath,
      fileName: path.basename(filePath),
      text: text.slice(0, 1500)
    };
  } catch {
    return null;
  }
}

function readDocxContext(filePath) {
  try {
    const AdmZip = require('adm-zip');
    const zip = new AdmZip(filePath);
    const entry = zip.getEntry('word/document.xml');
    if (!entry) return null;
    const xml = entry.getData().toString('utf8');
    const text = xml
      .replace(/<w:tab\/>/g, ' ')
      .replace(/<\/w:p>/g, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return null;
    return {
      filePath,
      fileName: path.basename(filePath),
      text: text.slice(0, 2000)
    };
  } catch {
    return null;
  }
}

function unique(items) {
  return [...new Set(items.filter(Boolean))];
}

function uniqueDocumentContexts(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = item.filePath || item.fileName;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

module.exports = { enrichTaskBlockContext };
