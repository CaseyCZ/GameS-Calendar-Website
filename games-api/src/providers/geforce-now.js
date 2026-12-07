import { config } from '../config.js';
import { cacheGet, cachePut } from '../db.js';
import { fetchJson } from '../lib/http.js';
import { canonicalGame, titleScore, uniq } from '../lib/normalize.js';

const PRIMARY_ENDPOINT = 'https://games.geforce.com/graphql';
// Public web-client identifier from NVIDIA's published mall/shared/assets/config/config.json.
// This is not a user credential or a documented third-party API key.
const PUBLIC_CLIENT_ID = 'ec7e38d4-03af-4b58-b131-cfb0495903ab';
const PAGE_SIZE = 750;

function query(first = PAGE_SIZE) {
  return `query($after: String) { apps(country:${JSON.stringify(config.gfnCountry)} language:${JSON.stringify(config.gfnLanguage)} first:${first} after:$after) { pageInfo { endCursor hasNextPage } items { id cmsId title sortName type images { GAME_BOX_ART KEY_ART HERO_IMAGE TV_BANNER GAME_ICON GAME_LOGO } variants { id title appStore publisherName osType storeId shortName storeUrl gfn { releaseDate status } } } } }`;
}

async function fetchPage(after = null, first = PAGE_SIZE) {
  const graph = query(first);
  return fetchJson(PRIMARY_ENDPOINT, {
    method: 'POST',
    attempts: 1,
    timeoutMs: 25_000,
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'NV-Client-ID': PUBLIC_CLIENT_ID
    },
    body: JSON.stringify({ query: graph, variables: { after } })
  });
}

function normalizeGfn(item) {
  const images = item?.images || {};
  const variants = item?.variants || [];
  const stores = uniq(variants.map(v => v?.appStore).filter(Boolean));
  const publishers = uniq(variants.map(v => v?.publisherName).filter(Boolean));
  const releases = variants.map(v => v?.gfn?.releaseDate).filter(Boolean).sort();
  const statuses = uniq(variants.map(v => v?.gfn?.status).filter(Boolean));
  return canonicalGame('geforceNow', {
    providerId: item?.id || item?.cmsId || item?.title,
    title: item?.title || item?.sortName || '',
    publishers,
    platforms: stores,
    releaseDate: releases[0] || null,
    media: {
      cover: images.GAME_BOX_ART || images.KEY_ART || images.GAME_ICON || '',
      hero: images.HERO_IMAGE || images.FEATURE_IMAGE || images.TV_BANNER || '',
      logo: images.GAME_LOGO || ''
    },
    subscriptions: {
      geforceNow: true
    },
    storeUrl: item?.id ? `https://play.geforcenow.com/games?game-id=${encodeURIComponent(item.id)}&utm_source=games-calendar&utm_campaign=game-detail` : '',
    sourceUrl: PRIMARY_ENDPOINT,
    rawHints: {
      cmsId: item?.cmsId || null,
      type: item?.type || null,
      stores,
      statuses,
      variants
    }
  });
}

function readPage(payload) {
  const apps = payload?.data?.apps || payload?.apps;
  if (payload?.errors?.length || !Array.isArray(apps?.items) ||
      typeof apps.pageInfo?.hasNextPage !== 'boolean') {
    throw new Error('Unexpected GeForce NOW catalog response');
  }
  if (apps.pageInfo.hasNextPage &&
      (!apps.items.length || typeof apps.pageInfo.endCursor !== 'string' || !apps.pageInfo.endCursor)) {
    throw new Error('Invalid GeForce NOW catalog pagination');
  }
  return apps;
}

export async function list({ force = false, maxPages = 12 } = {}) {
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 30) {
    throw new Error('Invalid GeForce NOW page limit');
  }
  // Old shared key may have been overwritten by a health probe.
  const key = `gfn:list:v3:${config.gfnCountry}:${config.gfnLanguage}:${maxPages}`;
  if (!force) {
    const cached = cacheGet(key);
    if (Array.isArray(cached) && cached.length) return cached;
  }
  const items = [];
  const cursors = new Set();
  let after = null;
  for (let page = 0; page < maxPages; page += 1) {
    const apps = readPage(await fetchPage(after));
    items.push(...apps.items);
    if (!apps.pageInfo.hasNextPage) break;
    after = apps.pageInfo.endCursor;
    if (cursors.has(after)) throw new Error('Repeated GeForce NOW catalog cursor');
    cursors.add(after);
  }
  const normalized = items.map(normalizeGfn).filter(item => item?.title);
  if (!normalized.length) throw new Error('Empty GeForce NOW catalog');
  return cachePut(key, 'geforceNow', normalized, config.ttl.gfn);
}

export async function search(queryText, { force = false, limit = 8 } = {}) {
  const q = String(queryText || '').trim();
  if (!q) return [];
  const all = await list({ force });
  return all.map(item => ({ item, score: titleScore(q, item.title) }))
    .filter(entry => entry.score >= 0.35)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(entry => entry.item);
}

export const geforceNowProvider = {
  name: 'geforceNow',
  capabilities: ['catalog', 'search', 'stores', 'releaseDate'],
  list,
  search,
  health: async () => {
    // Health probes check the live first page without touching any catalog cache.
    const apps = readPage(await fetchPage(null, 5));
    const all = apps.items.map(normalizeGfn).filter(item => item?.title);
    return {
      ok: all.length > 0,
      firstPageCount: all.length,
      endpoint: PRIMARY_ENDPOINT
    };
  }
};
