'use strict';

const SEPARATOR = '__';
const MODEL_KEY_SEPARATOR = '::';
const CLIENT_IDS = Object.freeze(['codex', 'antigravity', 'orca']);

function normalizeClientIds(value, fallback = CLIENT_IDS) {
  if (!Array.isArray(value)) return [...fallback];
  const set = new Set();
  for (const item of value) {
    const id = String(item == null ? '' : item).trim().toLowerCase();
    if (CLIENT_IDS.includes(id)) set.add(id);
  }
  return CLIENT_IDS.filter((id) => set.has(id));
}

function providerSupportsClient(provider, clientId) {
  if (!CLIENT_IDS.includes(clientId)) return false;
  if (!provider || !Array.isArray(provider.clients)) return true;
  return provider.clients.includes(clientId);
}

function effectiveModelClients(provider, model) {
  const pClients = provider && Array.isArray(provider.clients)
    ? normalizeClientIds(provider.clients, [])
    : [...CLIENT_IDS];
  if (!model || typeof model !== 'object' || !Array.isArray(model.clients)) {
    return pClients;
  }
  const mClients = new Set(normalizeClientIds(model.clients, []));
  return pClients.filter((id) => mClients.has(id));
}

function modelSupportsClient(provider, model, clientId) {
  if (!CLIENT_IDS.includes(clientId)) return false;
  return effectiveModelClients(provider, model).includes(clientId);
}

function isModelEnabledForClient(provider, model, clientId) {
  if (!provider || provider.enabled === false) return false;
  if (!model || (typeof model === 'object' && model.enabled === false)) return false;
  if (!clientId) return true;
  return modelSupportsClient(provider, model, clientId);
}

function modelIdOf(model) {
  if (typeof model === 'string') return model.trim();
  if (model && typeof model === 'object' && model.id != null) return String(model.id).trim();
  return '';
}

function normalizeSlugPart(value, fallback = 'provider') {
  const text = String(value == null ? '' : value).trim();
  return (text || fallback)
    .replace(/\s+/g, '-')
    .replace(/__+/g, '-')
    .replace(/[\/\\?#%]+/g, '-')
    .replace(/^-+|-+$/g, '') || fallback;
}

function slugify(providerId, modelId, providerName = providerId) {
  return `${normalizeSlugPart(providerName, providerId)}${SEPARATOR}${modelId}`;
}

function modelKey(providerId, modelId) {
  return `${providerId}${MODEL_KEY_SEPARATOR}${modelId}`;
}

function slugPrefix(provider, providers = []) {
  if (provider && provider.remote === true) return normalizeSlugPart(provider.id, 'remote');
  const base = normalizeSlugPart(provider && (provider.name || provider.id), provider && provider.id);
  const duplicate = providers.some((candidate) =>
    candidate && candidate.id !== provider.id &&
    normalizeSlugPart(candidate.name || candidate.id, candidate.id) === base,
  );
  return duplicate ? `${base}-${normalizeSlugPart(provider.id, 'provider')}` : base;
}

function slugForProvider(provider, modelId, providers = []) {
  return `${slugPrefix(provider, providers)}${SEPARATOR}${modelId}`;
}

function parseSlug(slug) {
  if (typeof slug !== 'string') return null;
  const raw = slug.trim();
  const at = raw.indexOf(SEPARATOR);
  if (at <= 0) return null;
  const providerId = raw.slice(0, at);
  const modelId = raw.slice(at + SEPARATOR.length);
  if (!providerId || !modelId) return null;
  return { providerId, modelId };
}

function orderModels(providers, order) {
  const all = [];
  const byKey = new Map();
  for (const provider of Array.isArray(providers) ? providers : []) {
    for (const model of Array.isArray(provider && provider.models) ? provider.models : []) {
      const modelId = modelIdOf(model);
      if (!provider || !provider.id || !modelId) continue;
      const item = { provider, model, providerId: provider.id, modelId, key: modelKey(provider.id, modelId) };
      all.push(item);
      byKey.set(item.key, item);
    }
  }
  const out = [];
  const used = new Set();
  for (const key of Array.isArray(order) ? order : []) {
    const item = byKey.get(String(key));
    if (item && !used.has(item.key)) {
      used.add(item.key);
      out.push(item);
    }
  }
  for (const item of all) {
    if (!used.has(item.key)) out.push(item);
  }
  return out;
}

module.exports = {
  SEPARATOR,
  CLIENT_IDS,
  normalizeClientIds,
  providerSupportsClient,
  effectiveModelClients,
  modelSupportsClient,
  isModelEnabledForClient,
  modelIdOf,
  normalizeSlugPart,
  slugify,
  slugPrefix,
  slugForProvider,
  parseSlug,
  modelKey,
  orderModels,
};
