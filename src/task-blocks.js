const { classifyActivity } = require('./classifier');

function buildTaskBlocks(samples, fileEvents = [], clipboardEvents = []) {
  const blocks = [];
  let current = null;

  for (const sample of samples) {
    const normalized = normalizeSample(sample);
    if (!current || shouldStartNewBlock(current, normalized)) {
      if (current) blocks.push(finalizeBlock(current, fileEvents, clipboardEvents));
      current = createBlock(normalized);
    } else {
      extendBlock(current, normalized);
    }
  }

  if (current) blocks.push(finalizeBlock(current, fileEvents, clipboardEvents));
  return blocks;
}

function normalizeSample(sample) {
  const classification = sample.category_label && sample.category_label !== '未识别'
    ? {
        category: sample.category || 'unknown',
        categoryLabel: sample.category_label,
        reason: sample.category_reason || ''
      }
    : classifyActivity(sample);
  return {
    capturedAt: sample.captured_at,
    appName: sample.app_name || 'Unknown',
    windowTitle: sample.window_title || '',
    browserDomain: sample.browser_domain || '',
    idleSeconds: Number(sample.idle_seconds || 0),
    category: classification.category || 'unknown',
    categoryLabel: classification.categoryLabel || '未识别',
    categoryReason: classification.reason || ''
  };
}

function createBlock(sample) {
  return {
    start: sample.capturedAt,
    end: sample.capturedAt,
    dominantCategory: sample.category,
    dominantCategoryLabel: sample.categoryLabel,
    categoryCounts: new Map([[sample.categoryLabel, 1]]),
    appCounts: new Map([[sample.appName, 1]]),
    domains: new Set(sample.browserDomain ? [sample.browserDomain] : []),
    titles: sample.windowTitle ? [sample.windowTitle] : [],
    totalSamples: 1,
    activeSamples: sample.idleSeconds >= 300 ? 0 : 1,
    idleSamples: sample.idleSeconds >= 300 ? 1 : 0,
    maxIdleSeconds: sample.idleSeconds
  };
}

function shouldStartNewBlock(block, sample) {
  const gapMs = new Date(sample.capturedAt).getTime() - new Date(block.end).getTime();
  if (gapMs > 5 * 60 * 1000) return true;
  if (sample.idleSeconds >= 300 && block.maxIdleSeconds < 300) return true;
  if (block.maxIdleSeconds >= 300 && sample.idleSeconds < 60) return true;

  const currentTopApp = topEntry(block.appCounts)?.name || '';
  const currentTopCategory = topEntry(block.categoryCounts)?.name || '';
  if (sample.categoryLabel !== currentTopCategory && isHardCategorySwitch(currentTopCategory, sample.categoryLabel)) return true;
  if (sample.categoryLabel !== currentTopCategory && block.totalSamples >= 6) return true;
  if (sample.appName !== currentTopApp && block.totalSamples >= 10) return true;
  if (sample.appName !== currentTopApp && sample.categoryLabel !== currentTopCategory) {
    return block.totalSamples >= 4;
  }

  return false;
}

function isHardCategorySwitch(previousCategory, nextCategory) {
  if (!previousCategory || !nextCategory || previousCategory === nextCategory) return false;
  const hardCategories = ['聊天', '休息/娱乐', '空闲'];
  return hardCategories.includes(previousCategory) || hardCategories.includes(nextCategory);
}

function extendBlock(block, sample) {
  block.end = sample.capturedAt;
  block.totalSamples += 1;
  if (sample.idleSeconds >= 300) block.idleSamples += 1;
  else block.activeSamples += 1;
  block.maxIdleSeconds = Math.max(block.maxIdleSeconds, sample.idleSeconds);

  increment(block.categoryCounts, sample.categoryLabel);
  increment(block.appCounts, sample.appName);
  if (sample.browserDomain) block.domains.add(sample.browserDomain);
  if (sample.windowTitle && block.titles[block.titles.length - 1] !== sample.windowTitle) {
    block.titles.push(sample.windowTitle);
    block.titles = block.titles.slice(-5);
  }

  const category = topEntry(block.categoryCounts);
  block.dominantCategoryLabel = category?.name || '未识别';
}

function finalizeBlock(block, fileEvents, clipboardEvents) {
  const startMs = new Date(block.start).getTime();
  const endMs = new Date(block.end).getTime() + 30_000;
  const topApp = topEntry(block.appCounts);
  const relatedFiles = fileEvents
    .filter((event) => inRange(event.captured_at, startMs, endMs))
    .map((event) => event.file_path || event.file_name)
    .filter(Boolean)
    .filter(unique)
    .slice(0, 6);
  const relatedClipboard = clipboardEvents
    .filter((event) => inRange(event.captured_at, startMs, endMs))
    .map((event) => event.detail ? `${clipboardTypeLabel(event.clipboard_type)}（${event.detail}）` : clipboardTypeLabel(event.clipboard_type))
    .slice(0, 6);

  return {
    key: makeBlockKey(block),
    start: block.start,
    end: block.end,
    durationMinutes: Math.max(1, Math.round(block.totalSamples * 0.5)),
    activeMinutes: Math.round(block.activeSamples * 0.5),
    idleMinutes: Math.round(block.idleSamples * 0.5),
    totalSamples: block.totalSamples,
    categoryLabel: block.dominantCategoryLabel,
    appName: topApp?.name || 'Unknown',
    domains: [...block.domains],
    titles: block.titles,
    relatedFiles,
    relatedClipboard,
    summary: buildRuleSummary(block, topApp?.name || 'Unknown', [...block.domains], relatedFiles)
  };
}

function makeBlockKey(block) {
  const topApp = topEntry(block.appCounts)?.name || 'Unknown';
  const title = block.titles[0] || block.titles[block.titles.length - 1] || '';
  return `${block.start}|${topApp}|${title}`;
}

function buildRuleSummary(block, appName, domains, relatedFiles) {
  const subject = block.titles[block.titles.length - 1] || domains[0] || appName;
  const parts = [`${block.dominantCategoryLabel}：${subject}`];
  if (domains.length) parts.push(`相关域名：${domains.slice(0, 3).join('、')}`);
  if (relatedFiles.length) parts.push(`相关文件：${relatedFiles.slice(0, 2).join('、')}`);
  return parts.join('；');
}

function increment(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}

function topEntry(map) {
  let best = null;
  for (const [name, count] of map.entries()) {
    if (!best || count > best.count) best = { name, count };
  }
  return best;
}

function inRange(isoDateTime, startMs, endMs) {
  const value = new Date(isoDateTime).getTime();
  return value >= startMs && value <= endMs;
}

function unique(value, index, array) {
  return array.indexOf(value) === index;
}

function clipboardTypeLabel(type) {
  return ({ text: '文本', image: '图片', file: '文件', empty: '空', unknown: '未知' })[type] || type;
}

module.exports = { buildTaskBlocks };
