'use strict';

const AGY_CATALOG_HEADER = 'X-Gptplus-Agy-Catalog';
// Leave room for agy's default 65,535-token response budget without overriding it.
const MIN_AGY_CONTEXT_WINDOW = 100_000;
const MAX_AGY_CONTEXT_WINDOW = 10_000_000;

function validAgyContextWindow(tokens) {
  return Number.isSafeInteger(tokens) && tokens >= MIN_AGY_CONTEXT_WINDOW && tokens <= MAX_AGY_CONTEXT_WINDOW;
}

function normalizeAgyContextWindow(raw) {
  return validAgyContextWindow(raw) ? raw : null;
}

function buildAgyCatalog(models, windowTokens) {
  if (!validAgyContextWindow(windowTokens)) return null;
  return { models: models.map((model) => ({ name: `models/${model.slug}`, inputTokenLimit: windowTokens })) };
}

module.exports = { AGY_CATALOG_HEADER, validAgyContextWindow, normalizeAgyContextWindow, buildAgyCatalog };
