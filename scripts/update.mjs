// Markety daily robot.
// 1. Downloads the government's register of licensed sponsors.
// 2. Reads open jobs from each company's public careers page (Greenhouse, Ashby, Lever, Workable,
//    SmartRecruiters, Teamtailor, Pinpoint, Recruitee, Personio, Workday, Oracle).
// 3. Keeps UK marketing jobs, works out the likely job code, checks the salary threshold.
// 4. Writes data/jobs.json (for the website) and data/run-log.json (what worked, what didn't).
// Runs on GitHub every morning. No keys or accounts needed.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { strictNamesMatch, NAME_CHECKED } from './discover.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const REGISTER_PAGE = 'https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers';
const UA = 'MarketyBot/1.0 (free UK sponsorship job board; links back to original ads)';

// ---------- helpers ----------

export function stripHtml(s = '') {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&pound;/g, '£').replace(/&#163;/g, '£').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}

const SUFFIXES = /\b(limited|ltd|plc|llp|lp|inc|incorporated|llc|uk|gb|group|holdings|holding|international|services|the|co|company|corporation|corp)\b/g;
export function normName(s = '') {
  return String(s).toLowerCase()
    .replace(/&/g, ' and ').replace(/\.com\b/g, '').replace(/['’`.]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ').replace(SUFFIXES, ' ').replace(/\s+/g, ' ').trim();
}

export function parseCsv(text) {
  const rows = []; let row = []; let field = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// Returns the lowest annual salary in GBP mentioned, or null.
export function parseSalary(text = '') {
  const t = String(text).replace(/ /g, ' ');
  if (!/£|gbp/i.test(t)) return null;
  const amounts = [];
  const re = /£\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k\b|K\b)?(?:\s*(?:-|–|to)\s*£?\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k\b|K\b)?)?([^.;\n]{0,25})/g;
  let m;
  while ((m = re.exec(t))) {
    const before = t.slice(Math.max(0, m.index - 12), m.index).toLowerCase();
    if (/up to\s*$|max(imum)?\s*$/.test(before)) continue; // a ceiling, not a guaranteed salary
    const after = (m[5] || '').toLowerCase();
    if (/(per|an|a|\/)\s*(hour|day|hr|week|month)|p\/?h\b|pd\b|daily|hourly/.test(after)) continue; // skip day/hour/month rates
    const toNum = (v, k) => { let n = parseFloat(String(v).replace(/,/g, '')); if (k || (n < 1000 && /k/.test(after.slice(0, 2)))) n *= 1000; return n; };
    const hasK = m[2] || m[4];
    const a = toNum(m[1], m[2] || (m[3] && m[4]));
    amounts.push(a);
    if (m[3]) amounts.push(toNum(m[3], m[4] || hasK));
  }
  const yearly = amounts.filter(n => n >= 15000 && n <= 500000);
  return yearly.length ? Math.min(...yearly) : null;
}

const UK_RE = /(united kingdom|\buk\b|\bgb\b|great britain|england|scotland|wales|northern ireland|london|manchester|birmingham|edinburgh|glasgow|bristol|leeds|cardiff|belfast|cambridge|oxford|brighton|liverpool|newcastle|nottingham|sheffield|reading|milton keynes|bath|york\b|leicester|southampton|aberdeen|dundee|exeter|norwich|guildford|cheltenham)/i;
// Places abroad that share a name with a UK town (New York, Cambridge MA, London Ontario...).
const NOT_UK_RE = /(united states|\busa\b|\bu\.s\.a?\b|canada(?!\s+(square|water|place))|ontario|australia|new zealand|,\s*(ma|nh|ct|al|ky|oh|nj|ny|pa|va|nc|tx|ca|on)\b)/i;
// Each place in a listing is checked on its own, so "New York · United States" no longer counts as UK.
export function isUk(location = '') {
  return String(location).split(/\s*(?:·|;|\|)\s*/).some(part => {
    const p = part.replace(/new york|new england|new jersey/gi, ' ');
    return (UK_RE.test(p) || /\bgbr\b/i.test(p)) && !NOT_UK_RE.test(part);
  });
}

export function classifyTitle(title, rules) {
  for (const r of rules.titleRules) {
    if (new RegExp(r.pattern, 'i').test(title)) return r.code; // may be null = not marketing
  }
  return null;
}

export function codeIsOpen(code, rules, today = new Date()) {
  const c = rules.codes[code];
  if (!c) return false;
  if (c.status === 'eligible') return true;
  if (c.status === 'tsl') return c.tslUntil ? today <= new Date(c.tslUntil + 'T23:59:59Z') : false;
  return false;
}

export function bars(code, rules) {
  const c = rules.codes[code];
  return {
    standard: Math.max(c.goingRate, rules.generalThreshold),
    newEntrant: Math.max(c.newEntrantRate ?? c.goingRate, rules.newEntrantThreshold),
  };
}

// ---------- sponsor register ----------

async function loadRegister(log) {
  const page = await (await fetch(REGISTER_PAGE, { headers: { 'User-Agent': UA } })).text();
  const link = page.match(/https:\/\/assets\.publishing\.service\.gov\.uk\/[^"']+\.csv/);
  if (!link) throw new Error('Could not find the sponsor register CSV link on GOV.UK');
  const csv = await (await fetch(link[0], { headers: { 'User-Agent': UA } })).text();
  const { map, count } = buildRegister(csv);
  log.register = { url: link[0], organisations: count };
  await writeCheckerFiles(csv, link[0]);
  return map;
}

export function buildRegister(csv) {
  const rows = parseCsv(csv);
  const header = rows[0].map(h => h.trim().toLowerCase());
  const iName = header.findIndex(h => h.startsWith('organisation'));
  const iRate = header.findIndex(h => h.includes('rating'));
  const iRoute = header.findIndex(h => h === 'route');
  const map = new Map();
  for (const r of rows.slice(1)) {
    const name = (r[iName] || '').trim();
    if (!name) continue;
    const route = (r[iRoute] || '').trim();
    const rating = (r[iRate] || '').trim();
    const names = [name, ...name.split(/\bt\/a\b|\btrading as\b/i).slice(1)];
    for (const n of names) {
      const key = normName(n);
      if (!key) continue;
      const e = map.get(key) || { name, routes: new Set(), ratings: new Set() };
      e.routes.add(route); e.ratings.add(rating);
      map.set(key, e);
    }
  }
  return { map, count: rows.length - 1 };
}

// Words a company's legal name often adds to its brand name (e.g. Monzo -> Monzo Bank).
const SAFE_EXTRA = new Set(['bank', 'technology', 'technologies', 'tech', 'platform', 'payments', 'ai', 'labs', 'digital', 'software',
  'systems', 'solutions', 'global', 'europe', 'operations', 'ventures', 'health', 'learning', 'finance', 'financial', 'media', 'studio', 'studios', 'market']);

export function findSponsor(company, register) {
  // If registerName is set, trust only that exact name.
  if (company.registerName) {
    const k = normName(company.registerName);
    return register.has(k) ? { ...register.get(k), match: 'exact' } : null;
  }
  const k = normName(company.name);
  if (register.has(k)) return { ...register.get(k), match: 'exact' };
  if (k.length >= 3) {
    for (const [key, e] of register) {
      if (!key.startsWith(k + ' ')) continue;
      const extra = key.slice(k.length + 1).split(' ');
      if (extra.every(w => SAFE_EXTRA.has(w))) return { ...e, match: 'partial' };
    }
  }
  return null;
}

// ---------- files for the "Check a company" page ----------
// Splits the register into small files by first letter, one organisation per line.

export function chunkKey(norm) {
  const c = (norm || '').charAt(0);
  return /[a-z]/.test(c) ? c : '0';
}

export function buildCheckerChunks(csv) {
  const rows = parseCsv(csv);
  const header = rows[0].map(h => h.trim().toLowerCase());
  const iName = header.findIndex(h => h.startsWith('organisation'));
  const iTown = header.findIndex(h => h.startsWith('town'));
  const iRate = header.findIndex(h => h.includes('rating'));
  const iRoute = header.findIndex(h => h === 'route');
  const routes = [];
  const orgs = new Map(); // name|town -> {name, town, pairs:Set}
  for (const r of rows.slice(1)) {
    const name = (r[iName] || '').trim();
    if (!name) continue;
    const town = (r[iTown] || '').trim();
    const route = (r[iRoute] || '').trim();
    const m = (r[iRate] || '').match(/\b([AB])\b\s*rating/i) || (r[iRate] || '').match(/\(([AB])/);
    const rating = m ? m[1].toUpperCase() : '';
    let ri = routes.indexOf(route); if (ri < 0) { routes.push(route); ri = routes.length - 1; }
    const key = name + '|' + town;
    const o = orgs.get(key) || { name, town, pairs: new Map() };
    o.pairs.set(ri, rating);
    orgs.set(key, o);
  }
  const chunks = {};
  const add = (k, rec) => (chunks[k] = chunks[k] || []).push(rec);
  for (const o of orgs.values()) {
    const pairs = [...o.pairs].map(([ri, rt]) => [ri, rt]);
    const rec = [o.name, o.town, pairs];
    add(chunkKey(normName(o.name)), rec);
    for (const alias of o.name.split(/\bt\/a\b|\btrading as\b/i).slice(1)) {
      const k = chunkKey(normName(alias));
      if (k !== chunkKey(normName(o.name))) add(k, [o.name, o.town, pairs, alias.trim()]);
    }
  }
  return { routes, chunks, organisations: orgs.size };
}

async function writeCheckerFiles(csv, url) {
  const { mkdir } = await import('node:fs/promises');
  const dir = path.join(DATA, 'register');
  await mkdir(dir, { recursive: true });
  const { routes, chunks, organisations } = buildCheckerChunks(csv);
  for (const [k, recs] of Object.entries(chunks)) {
    recs.sort((a, b) => a[0].localeCompare(b[0]));
    await writeFile(path.join(dir, `${k}.json`), '[\n' + recs.map(r => JSON.stringify(r)).join(',\n') + '\n]\n');
  }
  const date = (url.match(/(\d{4}-\d{2}-\d{2})\.csv$/) || [])[1] || new Date().toISOString().slice(0, 10);
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ registerDate: date, sourceUrl: url, organisations, routes }, null, 1));
}

// ---------- careers pages ----------

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const getJson = async (url, tries = 3) => {
  for (let i = 0; i < tries - 1; i++) {
    try { return await getJsonOnce(url); }
    catch (e) { if (!/HTTP (429|5\d\d)|abort/i.test(e.message)) throw e; await sleep(3000 * (i + 1)); }
  }
  return getJsonOnce(url);
};
const getJsonOnce = async (url) => {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(t); }
};

const getTextOnce = async (url) => {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally { clearTimeout(t); }
};
const getText = async (url, tries = 3) => {
  for (let i = 0; i < tries - 1; i++) {
    try { return await getTextOnce(url); }
    catch (e) { if (!/HTTP (429|5\d\d)|abort/i.test(e.message)) throw e; await sleep(3000 * (i + 1)); }
  }
  return getTextOnce(url);
};

// Small XML helpers for RSS/XML careers feeds (no extra packages needed).
export const xmlUnwrap = (s = '') => String(s).replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1').trim();
export const xmlTag = (block, tag) => {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  return m ? xmlUnwrap(m[1]) : '';
};
export const xmlBlocks = (text, tag) => text.match(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`, 'g')) || [];
const yearly = (freq = '') => /year|annual|annum/i.test(freq);

// Big-company systems (Workday, Oracle) hold thousands of jobs, so Markety searches them by keyword
// and only opens adverts whose title looks like marketing.
const SEARCH_WORDS = ['marketing', 'brand', 'communications', 'content', 'social media', 'PR', 'campaign', 'events', 'copywriter', 'SEO'];
// Time limits so a slow or unwilling careers site can never hold up the whole update.
const BIG_COMPANY_MS = 90 * 1000;     // per employer
const BIG_LANE_MS = 7 * 60 * 1000;    // all big employers together, per run
const LOOKS_MARKETING = /market|brand|communica|comms|content|social|\bpr\b|public relations|press|campaign|growth|event|copy|writer|design|editor|seo|ppc|crm|digital|media|creative|journalis|influencer|partnership|acquisition|lifecycle|advertis|insight/i;

// "Posted 3 Days Ago" -> an ISO date (Workday's job lists only give text like this).
export function workdayPosted(text = '', now = Date.now()) {
  const t = String(text).toLowerCase();
  if (/today/.test(t)) return new Date(now).toISOString();
  if (/yesterday/.test(t)) return new Date(now - 864e5).toISOString();
  const m = t.match(/(\d+)\+?\s*days?/);
  return m ? new Date(now - (Number(m[1]) + (t.includes('+') ? 1 : 0)) * 864e5).toISOString() : null;
}

export function parseWorkdayUrl(url) {
  const u = new URL(url);
  const tenant = u.hostname.split('.')[0];
  const parts = u.pathname.split('/').filter(Boolean).filter(p => !/^[a-z]{2}(-[A-Z]{2})?$/.test(p));
  return { origin: u.origin, tenant, site: parts[0] };
}

export function parseOracleUrl(url) {
  const u = new URL(url);
  const m = u.pathname.match(/\/sites\/([^/]+)/);
  return { origin: u.origin, site: m ? m[1] : 'CX' };
}

// Big-company systems slow down busy callers, so these requests are paced and patient.
const BIG_PAUSE_MS = 500;
let bigDeadline = Infinity; // set per employer
async function bigRequest(url, opts = {}) {
  let last = '';
  for (let i = 0; i < 2; i++) {
    if (Date.now() > bigDeadline) throw new Error('Out of time for this employer');
    await sleep(BIG_PAUSE_MS);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 25000);
    try {
      const res = await fetch(url, { ...opts, headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'en-GB,en;q=0.9', ...(opts.headers || {}) }, signal: ctrl.signal });
      if (res.ok) return await res.json();
      last = `HTTP ${res.status}`;
      if (!(res.status === 429 || res.status >= 500)) throw new Error(last);
      const wait = Number(res.headers.get('retry-after')) * 1000 || 5000;
      if (i === 0) await sleep(Math.min(wait, 15000));
    } catch (e) {
      if (/^HTTP 4/.test(e.message) && !/429/.test(e.message)) throw e;
      last = last || e.message;
      if (i === 0) await sleep(3000);
    } finally { clearTimeout(t); }
  }
  throw new Error(`Turned away (${last || 'timeout'})`);
}
const postJson = (url, body) => bigRequest(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const getBigJson = (url) => bigRequest(url);

export const BOARDS = {
  async greenhouse(slug) {
    const d = await getJson(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`);
    return (d.jobs || []).map(j => ({
      title: j.title, location: j.location?.name || '', url: j.absolute_url,
      posted: j.first_published || j.updated_at, text: stripHtml(j.content),
    }));
  },
  async ashby(slug) {
    const d = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`);
    return (d.jobs || []).filter(j => j.isListed !== false).map(j => {
      const comp = (j.compensation?.summaryComponents || []).find(c => /salary/i.test(c.compensationType || '') && (c.currencyCode || 'GBP') === 'GBP');
      const locs = [j.location, ...(j.secondaryLocations || []).map(s => s.location), j.address?.postalAddress?.addressCountry].filter(Boolean).join(' · ');
      return {
        title: j.title, location: locs, url: j.jobUrl, posted: j.publishedAt,
        text: (j.compensation?.compensationTierSummary || '') + ' ' + (j.descriptionPlain || ''),
        salary: comp?.minValue && (comp.interval || '1 YEAR').includes('YEAR') ? comp.minValue : null,
      };
    });
  },
  async lever(slug, host = 'api.lever.co') {
    const d = await getJson(`https://${host}/v0/postings/${slug}?mode=json`);
    return (Array.isArray(d) ? d : []).map(j => ({
      title: j.text, location: [j.categories?.location, ...(j.categories?.allLocations || []), j.country].filter(Boolean).join(' · '),
      url: j.hostedUrl, posted: j.createdAt ? new Date(j.createdAt).toISOString() : null,
      text: (j.descriptionPlain || '') + ' ' + (j.additionalPlain || '') + ' ' + (j.lists || []).map(l => stripHtml(l.content)).join(' '),
      salary: j.salaryRange?.currency === 'GBP' && /year|annual/i.test(j.salaryRange?.interval || 'per-year-salary') ? j.salaryRange.min : null,
    }));
  },
  async 'lever-eu'(slug) { return BOARDS.lever(slug, 'api.eu.lever.co'); },
  async workable(slug) {
    const d = await getJson(`https://apply.workable.com/api/v1/widget/accounts/${slug}`);
    return (d.jobs || []).map(j => ({
      title: j.title, location: [j.city, j.state, j.country].filter(Boolean).join(', '),
      url: j.url || j.shortlink, posted: j.published_on || j.created_at, text: '',
    }));
  },
  async smartrecruiters(slug) {
    const list = [];
    for (let offset = 0; offset < 1000; offset += 100) {
      const d = await getJson(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?country=gb&limit=100&offset=${offset}`);
      list.push(...(d.content || []));
      if (!d.content || d.content.length < 100) break;
    }
    return list.map(j => ({
      title: j.name, location: j.location?.fullLocation || [j.location?.city, j.location?.country].filter(Boolean).join(', '),
      url: `https://jobs.smartrecruiters.com/${slug}/${j.id}`, posted: j.releasedDate, text: '',
      // The full advert is only fetched for jobs that pass the other checks.
      loadText: async () => {
        const det = await getJson(`https://api.smartrecruiters.com/v1/companies/${slug}/postings/${j.id}`);
        return stripHtml(Object.values(det.jobAd?.sections || {}).map(x => x?.text || '').join(' '));
      },
    }));
  },
  async teamtailor(slug) {
    const xml = await getText(`https://${slug}.teamtailor.com/jobs.rss`);
    return xmlBlocks(xml, 'item').map(it => {
      const loc = xmlBlocks(it, 'tt:location').map(l => [xmlTag(l, 'tt:city') || xmlTag(l, 'tt:name'), xmlTag(l, 'tt:country')].filter(Boolean).join(', '));
      const pub = xmlTag(it, 'pubDate');
      return {
        title: stripHtml(xmlTag(it, 'title')), location: loc.join(' · '), url: xmlTag(it, 'link'),
        posted: pub ? new Date(pub).toISOString() : null, text: stripHtml(xmlTag(it, 'description')),
      };
    });
  },
  async pinpoint(slug) {
    const d = await getJson(`https://${slug}.pinpointhq.com/postings.json`);
    return (d.data || []).map(j => ({
      title: j.title, location: [j.location?.name, j.location?.city, j.location?.province].filter(Boolean).join(' · '),
      url: j.url, posted: null,
      text: stripHtml([j.description, j.key_responsibilities, j.skills_knowledge_expertise, j.benefits].filter(Boolean).join(' ')),
      salary: j.compensation_visible && (j.compensation_currency || 'GBP') === 'GBP' && yearly(j.compensation_frequency) && j.compensation_minimum
        ? Number(j.compensation_minimum) : null,
    }));
  },
  async recruitee(slug) {
    const d = await getJson(`https://${slug}.recruitee.com/api/offers/`);
    return (d.offers || []).filter(j => !j.status || j.status === 'published').map(j => ({
      title: j.title, location: [...new Set([j.location || [j.city, j.country].filter(Boolean).join(', '), ...(j.locations || []).slice(1).map(l => [l.city, l.country].filter(Boolean).join(', '))].filter(Boolean))].join(' · '),
      url: j.careers_url, posted: j.published_at ? new Date(j.published_at.replace(' UTC', 'Z').replace(' ', 'T')).toISOString() : null,
      text: stripHtml((j.description || '') + ' ' + (j.requirements || '')),
      salary: j.salary?.currency === 'GBP' && yearly(j.salary?.period) && j.salary?.min ? Number(j.salary.min) : null,
    }));
  },
  async personio(slug) {
    const xml = await getText(`https://${slug}.jobs.personio.de/xml?language=en`);
    return xmlBlocks(xml, 'position').map(p => {
      const id = xmlTag(p, 'id');
      const offices = [xmlTag(p, 'office'), ...xmlBlocks(p, 'additionalOffice').map(o => xmlUnwrap(o.replace(/<\/?additionalOffice[^>]*>/g, '')))];
      return {
        title: stripHtml(xmlTag(p, 'name')), location: offices.filter(Boolean).join(' · '),
        url: `https://${slug}.jobs.personio.de/job/${id}`, posted: xmlTag(p, 'createdAt') || null,
        text: stripHtml(xmlBlocks(p, 'value').map(v => xmlUnwrap(v.replace(/<\/?value[^>]*>/g, ''))).join(' ') || xmlTag(p, 'jobDescriptionCombined')),
      };
    });
  },
  async workday(url) {
    const { origin, tenant, site } = parseWorkdayUrl(url);
    const base = `${origin}/wday/cxs/${tenant}/${site}`;
    const found = new Map();
    for (const word of SEARCH_WORDS) {
      if (Date.now() > bigDeadline) break;
      for (let offset = 0; offset < 40; offset += 20) {
        const d = await postJson(`${base}/jobs`, { appliedFacets: {}, limit: 20, offset, searchText: word });
        const list = d.jobPostings || [];
        for (const j of list) if (j.externalPath && LOOKS_MARKETING.test(j.title || '')) found.set(j.externalPath, j);
        if (list.length < 20 || offset + 20 >= (d.total || 0)) break;
      }
    }
    const jobs = [];
    for (const [p, j] of found) {
      if (Date.now() > bigDeadline) break;
      // Skip opening adverts that are clearly abroad; "2 Locations" etc. are checked on the advert itself.
      if (j.locationsText && !/locations?$/i.test(j.locationsText) && !isUk(j.locationsText)) continue;
      try {
        const info = (await getBigJson(base + p)).jobPostingInfo || {};
        jobs.push({
          title: info.title || j.title,
          location: [info.location, ...(info.additionalLocations || []), info.country?.descriptor].filter(Boolean).join(' · '),
          url: info.externalUrl || `${origin}/${site}${p}`,
          posted: info.startDate ? new Date(info.startDate + 'T00:00:00Z').toISOString() : workdayPosted(j.postedOn),
          text: stripHtml(info.jobDescription || ''),
        });
      } catch { /* advert closed between search and fetch */ }
    }
    return jobs;
  },
  async oracle(url) {
    const { origin, site } = parseOracleUrl(url);
    const api = `${origin}/hcmRestApi/resources/latest`;
    const found = new Map();
    for (const word of SEARCH_WORDS) {
      if (Date.now() > bigDeadline) break;
      for (let offset = 0; offset < 50; offset += 25) {
        const d = await getBigJson(`${api}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations`
          + `&finder=findReqs;siteNumber=${site},keyword=%22${encodeURIComponent(word)}%22,limit=25,offset=${offset},sortBy=POSTING_DATES_DESC`);
        const list = d.items?.[0]?.requisitionList || [];
        for (const j of list) {
          const countries = [j.PrimaryLocationCountry, ...(j.secondaryLocations || []).map(l => l.CountryCode)];
          if (LOOKS_MARKETING.test(j.Title || '') && countries.includes('GB')) found.set(j.Id, j);
        }
        if (list.length < 25) break;
      }
    }
    const jobs = [];
    for (const [id, j] of found) {
      if (Date.now() > bigDeadline) break;
      let text = stripHtml([j.ShortDescriptionStr, j.ExternalResponsibilitiesStr, j.ExternalQualificationsStr].filter(Boolean).join(' '));
      try {
        const it = (await getBigJson(`${api}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${id}%22,siteNumber=${site}`)).items?.[0] || {};
        text = stripHtml([it.ExternalDescriptionStr, it.ExternalResponsibilitiesStr, it.ExternalQualificationsStr].filter(Boolean).join(' ')) || text;
      } catch {}
      jobs.push({
        title: j.Title, location: [j.PrimaryLocation, ...(j.secondaryLocations || []).map(l => l.Name)].filter(Boolean).join(' · '),
        url: `${origin}/hcmUI/CandidateExperience/en/sites/${site}/job/${id}`, posted: j.PostedDate ? new Date(j.PostedDate + 'T00:00:00Z').toISOString() : null,
        text,
      });
    }
    return jobs;
  },
};

export const ALL_ATS = ['greenhouse', 'ashby', 'lever', 'lever-eu', 'workable', 'smartrecruiters', 'teamtailor', 'pinpoint', 'recruitee', 'personio'];

async function fetchCompanyJobs(company) {
  const order = company.ats ? [company.ats] : ALL_ATS;
  const errors = [];
  for (const ats of order) {
    try {
      const jobs = await BOARDS[ats](company.url || company.slug);
      if (jobs.length || company.ats) return { ats, jobs };
      errors.push(`${ats}: no jobs`);
    } catch (e) { errors.push(`${ats}: ${e.message}`); }
  }
  return { ats: null, jobs: [], errors };
}

// ---------- Adzuna (job-search service) ----------
// Used only when ADZUNA_APP_ID and ADZUNA_APP_KEY are set as GitHub secrets.
// Adzuna is asked at most once a day (its limits are small); in between, the saved copy is re-checked.
const ADZUNA_CATEGORIES = [['pr-advertising-marketing-jobs', 30], ['creative-design-jobs', 6]];
// (With a 20-call cap: about 18 pages of marketing ads, then the rest on creative/design.) // [category, max pages of 50]
const ADZUNA_EVERY_HOURS = 20;
// Most Adzuna calls per fetch. 20 keeps a free test account (25 calls) safe; raise to 40 on a paid plan.
const ADZUNA_MAX_CALLS = Number(process.env.ADZUNA_MAX_CALLS || 20);
// Recruitment agencies advertise for clients, so their own sponsor licence says nothing about the job.
const AGENCY_NAMES = new Set(['hays', 'michael page', 'page personnel', 'page executive', 'page group', 'robert half', 'robert walters',
  'reed', 'reed specialist recruitment', 'adecco', 'randstad', 'morgan mckinley', 'harvey nash', 'hudson', 'manpowergroup', 'manpower',
  'kelly services', 'pertemps', 'office angels', 'sthree', 'huxley', 'computer futures', 'nigel frank', 'frank', 'hamilton barnes',
  'venn', 'goodman masson', 'sellick partnership', 'macildowie', 'hireful', 'orion', 'gi', 'allegis', 'aston carter', 'tiger',
  'blue arrow', 'search consultancy', 'cooper lomaz', 'stopgap', 'major players', 'aspire', 'digital gurus', 'propel', 'forward role',
  'sanderson', 'investigo', 'fusion people', 'lorien', 'eden scott', 'nicholson glover', 'salt', 'socially recruited', 'talentpool']);
const AGENCY_RE = /\b(recruit\w*|staffing|resourcing|personnel|headhunt\w*|executive search|employment|talent (solutions|partners|acquisition)|appointments|jobs?)\b/i;
export function isAgency(name = '') { const n = normName(name); return AGENCY_NAMES.has(n) || AGENCY_RE.test(name); }

export function mapAdzunaAd(a) {
  const predicted = String(a.salary_is_predicted ?? '1') !== '0';
  const sal = !predicted && Number(a.salary_min) >= 15000 ? Number(a.salary_min) : null;
  return {
    id: String(a.id), title: stripHtml(a.title || ''), company: (a.company?.display_name || '').trim(),
    location: [a.location?.display_name, ...(a.location?.area || []).slice(0, 2)].filter(Boolean).join(' · '),
    url: a.redirect_url, posted: a.created || null, text: stripHtml(a.description || ''), salary: sal,
  };
}

export async function loadAdzuna({ register, rules, log }) {
  const id = process.env.ADZUNA_APP_ID, key = process.env.ADZUNA_APP_KEY;
  const statePath = path.join(DATA, 'adzuna.json');
  let state = { lastFetch: null, ads: [] };
  try { state = JSON.parse(await readFile(statePath, 'utf8')); } catch {}
  if (!id || !key) { log.adzuna = { status: 'off: no Adzuna key set' }; return []; }
  const maxAge = (rules.maxAgeDays || 30) * 864e5;
  const due = !state.lastFetch || Date.now() - new Date(state.lastFetch) > ADZUNA_EVERY_HOURS * 36e5;
  const info = { status: due ? 'fetched' : 'used saved copy', calls: 0, adsSeen: 0 };
  if (due) {
    const keep = new Map(state.ads.map(a => [a.id, a]));
    try {
      for (const [category, maxPages] of ADZUNA_CATEGORIES) {
        for (let page = 1; page <= maxPages; page++) {
          const reserve = category === ADZUNA_CATEGORIES[0][0] ? 2 : 0; // leave a couple of calls for creative/design
          if (info.calls >= ADZUNA_MAX_CALLS - reserve) break;
          const url = `https://api.adzuna.com/v1/api/jobs/gb/search/${page}?app_id=${encodeURIComponent(id)}&app_key=${encodeURIComponent(key)}`
            + `&results_per_page=50&category=${category}&max_days_old=${rules.maxAgeDays || 30}&sort_by=date&content-type=application/json`;
          info.calls++;
          const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
          if (!res.ok) throw new Error(`Adzuna HTTP ${res.status} on ${category} page ${page}`);
          const results = (await res.json()).results || [];
          info.adsSeen += results.length;
          for (const raw of results) {
            const a = mapAdzunaAd(raw);
            // Keep only ads worth re-checking later, so the saved copy stays small.
            if (!a.company || !a.url || isAgency(a.company) || !isUk(a.location) || !classifyTitle(a.title, rules)) continue;
            if (!findSponsor({ name: a.company }, register)) continue;
            keep.set(a.id, a);
          }
          if (results.length < 50) break;
          await sleep(3500); // stay well under Adzuna's per-minute limit
        }
      }
      state.lastFetch = new Date().toISOString();
    } catch (e) { info.status = 'error: ' + e.message.replace(key, '***').replace(id, '***'); }
    state.ads = [...keep.values()].filter(a => !a.posted || Date.now() - new Date(a.posted) <= maxAge);
    await writeFile(statePath, JSON.stringify(state, null, 0).replace(/},{/g, '},\n{'));
  }
  info.adsSaved = state.ads.length;
  log.adzuna = info;
  return state.ads;
}

// ---------- main ----------

async function main() {
  const rules = JSON.parse(await readFile(path.join(DATA, 'rules.json'), 'utf8'));
  const { companies: allCompanies } = JSON.parse(await readFile(path.join(DATA, 'companies.json'), 'utf8'));
  // Skip automatic finds that fail the stricter name check (the discovery robot removes them from the list).
  // Big employers on Workday/Oracle live in their own file, which the robots never rewrite.
  let big = [];
  try { big = JSON.parse(await readFile(path.join(DATA, 'big-companies.json'), 'utf8')).companies || []; } catch {}
  const companies = [...big, ...allCompanies].filter(c => !(c.auto && NAME_CHECKED.has(c.ats) && !strictNamesMatch(c.name, c.registerName || '')));
  const log = { startedAt: new Date().toISOString(), companies: [], skipped: {} };
  const skip = (why) => { log.skipped[why] = (log.skipped[why] || 0) + 1; };

  const register = await loadRegister(log);
  const out = [];
  // Remember when Markety first found each job (kept for 60 days), so only genuinely new ones get the New tag.
  let previous = new Map();
  let firstRun = true;
  try {
    const seen = JSON.parse(await readFile(path.join(DATA, 'seen.json'), 'utf8'));
    previous = new Map(Object.entries(seen)); firstRun = false;
  } catch {
    try {
      const prev = JSON.parse(await readFile(path.join(DATA, 'jobs.json'), 'utf8'));
      if (!prev.demo) { firstRun = false; previous = new Map(prev.jobs.map(j => [j.id, [j.firstSeen, j.posted].filter(Boolean).sort()[0]])); }
    } catch {}
  }
  const nowIso = new Date().toISOString();
  const today = new Date();

  const processCompany = async (company) => {
    const entry = { name: company.name, slug: company.slug };
    const sponsor = findSponsor(company, register);
    entry.sponsor = sponsor ? { name: sponsor.name, match: sponsor.match } : null;
    const { ats, jobs, errors } = await fetchCompanyJobs(company);
    entry.ats = ats; entry.jobsFound = jobs.length;
    if (errors && !ats) entry.problem = 'Careers page not found: ' + errors.join('; ');
    log.companies.push(entry);
    if (!ats) return;
    if (!sponsor || ![...sponsor.routes].some(r => /skilled worker/i.test(r))) {
      entry.problem = sponsor ? 'On the register, but not for Skilled Worker' : 'Not found on the sponsor register (add registerName if it should be)';
      jobs.forEach(() => skip('company not a Skilled Worker sponsor'));
      return;
    }
    for (const j of jobs) await addJob(j, company, sponsor, ats);
  };
  const addJob = async (j, company, sponsor, ats) => {
    {
      if (!j.title || !j.url) { skip('missing title or link'); return; }
      if (j.posted && Date.now() - new Date(j.posted).getTime() > (rules.maxAgeDays || 30) * 864e5) { skip('posted too long ago'); return; }
      if (!isUk(j.location)) { skip('not UK-based'); return; }
      const code = classifyTitle(j.title, rules);
      if (!code) { skip('not a marketing role'); return; }
      if (!codeIsOpen(code, rules, today)) { skip(`job code ${code} not open for sponsorship`); return; }
      const b = bars(code, rules);
      let text = j.text;
      if (!j.salary && !text && j.loadText) { try { text = await j.loadText(); } catch { text = ''; } }
      const salary = j.salary || parseSalary(text);
      let verdict;
      if (salary == null) verdict = 'no_salary';
      else if (salary >= b.standard) verdict = 'meets';
      else if (salary >= b.newEntrant) verdict = 'new_entrant';
      else { skip('salary below threshold'); return; }
      out.push({
        id: `${ats}:${company.slug}:${Buffer.from(j.url).toString('base64url').slice(-16)}`,
        title: j.title.trim(), company: company.name, location: j.location.split(' · ').slice(0, 2).join(' · '),
        url: j.url, posted: j.posted || null, salaryMin: salary, code,
        codeName: rules.codes[code].name, codeStatus: rules.codes[code].status, tslUntil: rules.codes[code].tslUntil || null,
        bars: b, verdict,
        sponsor: { name: sponsor.name, rating: [...sponsor.ratings].join(', '), match: sponsor.match },
        source: ats, ...(j.via ? { via: j.via } : {}),
      });
      const last = out[out.length - 1];
      last.firstSeen = previous.get(last.id) || (firstRun ? (last.posted || nowIso) : nowIso);
    }
  };
  // Big employers (Workday/Oracle) go one at a time in their own lane; everyone else 8 at a time.
  const isBig = (c) => c.ats === 'workday' || c.ats === 'oracle';
  const small = companies.filter(c => !isBig(c)), bigOnes = companies.filter(isBig);
  let ci = 0;
  await Promise.all([
    ...Array.from({ length: 8 }, async () => { while (ci < small.length) await processCompany(small[ci++]); }),
    (async () => {
      const laneEnd = Date.now() + BIG_LANE_MS;
      for (const c of bigOnes) {
        if (Date.now() > laneEnd) { log.companies.push({ name: c.name, slug: c.slug, ats: c.ats, jobsFound: 0, problem: 'Skipped this run: big-employer time limit reached' }); continue; }
        bigDeadline = Math.min(Date.now() + BIG_COMPANY_MS, laneEnd);
        const t0 = Date.now();
        await processCompany(c);
        const e = [...log.companies].reverse().find(x => x.slug === c.slug);
        console.log(`${c.name} (${c.ats}): ${e?.jobsFound ?? 0} jobs in ${Math.round((Date.now() - t0) / 1000)}s${e?.problem ? ' - ' + e.problem : ''}`);
      }
      bigDeadline = Infinity;
    })(),
  ]);

  // Adzuna: same checks as everything else, skipping roles already found on the employer's own site.
  const seenRole = new Set(out.map(j => normName(j.company) + '|' + normName(j.title)));
  const adzunaAds = await loadAdzuna({ register, rules, log });
  let adzunaKept = 0;
  for (const a of adzunaAds) {
    if (seenRole.has(normName(a.company) + '|' + normName(a.title))) { skip('already listed from the company site'); continue; }
    const sponsor = findSponsor({ name: a.company }, register);
    if (!sponsor || ![...sponsor.routes].some(r => /skilled worker/i.test(r))) { skip('company not a Skilled Worker sponsor'); continue; }
    const before = out.length;
    await addJob({ ...a, via: 'adzuna' }, { name: a.company, slug: normName(a.company).replace(/ /g, '-') }, sponsor, 'adzuna');
    if (out.length > before) { seenRole.add(normName(a.company) + '|' + normName(a.title)); adzunaKept++; }
  }
  if (log.adzuna) log.adzuna.jobsKept = adzunaKept;

  out.sort((a, b) => (new Date(b.posted || 0) - new Date(a.posted || 0)) || (new Date(b.firstSeen || 0) - new Date(a.firstSeen || 0)));
  log.finishedAt = new Date().toISOString();
  log.kept = out.length;
  await writeFile(path.join(DATA, 'jobs.json'), JSON.stringify({ generatedAt: log.finishedAt, rulesChecked: rules.lastChecked, demo: false, jobs: out }, null, 1));
  await writeFile(path.join(DATA, 'run-log.json'), JSON.stringify(log, null, 1));
  for (const j of out) if (!previous.has(j.id)) previous.set(j.id, j.firstSeen);
  const cutoff = Date.now() - 60 * 864e5;
  const seenOut = Object.fromEntries([...previous].filter(([, d]) => d && new Date(d).getTime() > cutoff).sort());
  await writeFile(path.join(DATA, 'seen.json'), JSON.stringify(seenOut, null, 0).replace(/,"/g, ',\n"'));
  console.log(`Kept ${out.length} jobs from ${companies.length} companies.`, log.skipped);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(e); process.exit(1); });
}
