'use strict';

const { modelKey } = require('./model-utils.js');
const AGY_CATALOG_HEADER = 'X-Gptplus-Agy-Catalog';
// Leave room for agy's default 65,535-token response budget without overriding it.
const MIN_AGY_CONTEXT_WINDOW = 100_000;
const MAX_AGY_CONTEXT_WINDOW = 10_000_000;

function validAgyContextWindow(tokens) {
  return Number.isSafeInteger(tokens) && tokens >= MIN_AGY_CONTEXT_WINDOW && tokens <= MAX_AGY_CONTEXT_WINDOW;
}

function normalizeAgyContextWindows(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([key, tokens]) => key.includes('::') && validAgyContextWindow(tokens)));
}

function buildAgyCatalog(models, windows) {
  let hasOverride = false;
  const entries = models.map((model) => {
    const tokens = windows?.[modelKey(model.providerId, model.modelId)];
    const entry = { name: `models/${model.slug}` };
    if (validAgyContextWindow(tokens)) {
      hasOverride = true;
      entry.inputTokenLimit = tokens;
    }
    return entry;
  });
  return hasOverride ? { models: entries } : null;
}

module.exports = { AGY_CATALOG_HEADER, validAgyContextWindow, normalizeAgyContextWindows, buildAgyCatalog };
