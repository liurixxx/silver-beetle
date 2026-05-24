const config = require('./config');
const db = require('./db');
const { analyzeTaskBlock } = require('./ollama');
const { enrichTaskBlockContext } = require('./context-reader');

async function analyzeTaskBlocks(blocks, options = {}) {
  const limit = options.limit || 12;
  const candidates = blocks
    .filter((block) => block.activeMinutes >= 2)
    .filter((block) => !db.getTaskBlockAnalysis(block.key))
    .slice(-limit);

  const results = [];
  for (const block of candidates) {
    const enriched = await enrichTaskBlockContext(block, { includeVision: options.includeVision !== false });
    const analysis = await analyzeTaskBlock(enriched);
    if (analysis.ok) {
      db.saveTaskBlockAnalysis(block.key, config.ollamaModel, analysis);
    }
    results.push({ blockKey: block.key, ok: analysis.ok, error: analysis.error, analysis });
  }
  return {
    ok: true,
    requested: candidates.length,
    analyzed: results.filter((item) => item.ok).length,
    results
  };
}

module.exports = { analyzeTaskBlocks };
