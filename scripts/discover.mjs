// Markety discovery robot.
// Works through every Skilled Worker sponsor on the Home Office register, in batches,
// and checks whether the company has a public careers page on a common hiring system.
// A company is only added when the careers page clearly belongs to that sponsor.
// New finds are added to data/companies.json (marked "auto": true).

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseCsv, normName, xmlTag, xmlBlocks } from './update.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const REGISTER_PAGE = 'https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers';
const UA = 'MarketyBot/1.0 (free UK sponsorship job board; links back to original ads)';
const BATCH = Number(process.env.DISCOVERY_BATCH || 4000);
const CONCURRENCY = 12;
// Stop early (and carry on next run) so the job never hits GitHub's time limit.
const TIME_BUDGET_MS = Number(process.env.DISCOVERY_MINUTES || 16) * 60 * 1000;
const ORDER_VERSION = 2; // bump when the search order changes, so the search restarts from the top

// Sponsors likely to hire marketers are checked first.
const HIGH_PRIORITY = /\b(marketing|media|digital|creative|brand|brands|communications|comms|pr|advertising|agency|studio|studios|content|publishing|publishers|entertainment|games|gaming|music|fashion|beauty|cosmetics|retail|consumer|foods|drinks|beverages|tech|technology|technologies|software|labs|ai|data|analytics|fintech|payments|bank|capital|insurance|consulting|consultancy|ventures|events|travel|hospitality|hotels|ecommerce|commerce|marketplace|platform|app|apps|io|hq|group)\b/;

// Sponsors very unlikely to advertise marketing roles go to the back of the queue.
const LOW_PRIORITY = /\b(care|carers|nursing|homecare|healthcare|dental|surgery|pharmacy|medical practice|gp|restaurant|takeaway|kebab|pizza|curry|nhs|trust|church|mosque|temple|gurdwara|school|academy|nursery|farm|farms|construction|builders|plumbing|mechanics|garage|cleaning|security services|transport|haulage|taxi|barber|salon)\b/;

// Stricter than normName: only legal suffixes are removed, so "UK Wise Group" stays different from "Wise".
export function strictNorm(s = '') {
  return String(s).toLowerCase().replace(/&/g, ' and ').replace(/\.com\b/g, '').replace(/['\u2019`.]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(limited|ltd|plc|llp|lp|inc|incorporated|llc|the|co)\b/g, ' ').replace(/\s+/g, ' ').trim();
}
const splitTA = (n) => n.split(/\bt\/a\b|\btrading as\b/i).map(x => x.trim()).filter(Boolean);

export function slugCandidates(orgName) {
  const out = new Set();
  for (const p of splitTA(orgName).reverse()) {           // trading name first
    for (const words of [strictNorm(p).split(' '), normName(p).split(' ')].map(w => w.filter(Boolean))) {
      if (!words.length) continue;
      const joined = words.join('');
      if (joined.length >= 3) out.add(joined);
      if (words.length > 1) out.add(words.join('-'));
    }
    const first = normName(p).split(' ')[0];
    if (first && first.length >= 4) out.add(first);
  }
  return [...out].slice(0, 5);
}

const SAFE_EXTRA = new Set(['bank', 'technology', 'technologies', 'tech', 'platform', 'payments', 'ai', 'labs', 'digital', 'software',
  'systems', 'solutions', 'global', 'europe', 'operations', 'ventures', 'health', 'learning', 'finance', 'financial', 'media', 'studio',
  'studios', 'and', 'hq', 'app', 'io']);

// Does the company name shown on a careers page belong to this register entry?
export function namesMatch(boardName, orgName) {
  const b = strictNorm(boardName);
  if (!b) return false;
  const candidates = splitTA(orgName).map(strictNorm);
  for (const o of candidates) {
    if (!o) continue;
    if (o === b || o.replace(/ /g, '') === b.replace(/ /g, '')) return true;
    const [short, long] = o.length < b.length ? [o, b] : [b, o];
    if (short.length >= 3 && long.startsWith(short + ' ') && long.slice(short.length + 1).split(' ').every(w => SAFE_EXTRA.has(w))) return true;
  }
  return false;
}

// Stricter check for systems where any slug guess is tried (SmartRecruiters, Recruitee, Personio, Teamtailor).
// The careers page must carry the sponsor's own legal name, not just its trading name: this stops a franchisee's
// licence (e.g. "X Foods Ltd T/A Dominos") being attached to the brand's head-office jobs.
const STRICT_EXTRA = new Set(['software', 'technology', 'technologies', 'tech', 'labs', 'payments', 'bank', 'platform', 'ai', 'uk']);
const GENERIC = new Set(['agency', 'studio', 'studios', 'digital', 'media', 'group', 'labs', 'creative', 'marketing', 'consulting',
  'solutions', 'partners', 'ventures', 'global', 'tech', 'technology', 'software', 'services', 'holdings', 'brands', 'capital', 'design']);
export function strictNamesMatch(boardName, orgName) {
  if (splitTA(orgName).length > 1) return false; // trading under another name: too easy to confuse with someone else
  const b = strictNorm(boardName);
  const o = strictNorm(splitTA(orgName)[0] || '');
  if (!b || !o || b.replace(/ /g, '').length < 4 || GENERIC.has(b)) return false;
  if (o === b || o.replace(/ /g, '') === b.replace(/ /g, '')) return true;
  return o.startsWith(b + ' ') && o.slice(b.length + 1).split(' ').every(w => STRICT_EXTRA.has(w));
}
export const NAME_CHECKED = new Set(['smartrecruiters', 'recruitee', 'personio', 'teamtailor']);

async function getText(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.text();
  } catch { return null; } finally { clearTimeout(t); }
}

async function getJson(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; } finally { clearTimeout(t); }
}

// Each check returns { ats, slug, boardName, jobs } or null.
const CHECKS = [
  async (slug, org) => {
    const d = await getJson(`https://boards-api.greenhouse.io/v1/boards/${slug}`);
    if (!d || !d.name || !namesMatch(d.name, org)) return null;
    return { ats: 'greenhouse', slug, boardName: d.name };
  },
  async (slug, org) => {
    const d = await getJson(`https://apply.workable.com/api/v1/widget/accounts/${slug}`);
    if (!d || !d.name || !namesMatch(d.name, org)) return null;
    return { ats: 'workable', slug, boardName: d.name };
  },
  // Ashby and Lever don't return a company name, so only accept an exact full-name slug with live jobs.
  async (slug, org, exact) => {
    if (!exact) return null;
    const d = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
    if (!d || !Array.isArray(d.jobs) || !d.jobs.length) return null;
    return { ats: 'ashby', slug, boardName: null };
  },
  async (slug, org, exact) => {
    if (!exact) return null;
    const d = await getJson(`https://api.lever.co/v0/postings/${slug}?mode=json&limit=1`);
    if (!Array.isArray(d) || !d.length) return null;
    return { ats: 'lever', slug, boardName: null };
  },
  // These four show the company's name, so any likely slug can be tried safely.
  async (slug, org) => {
    const d = await getJson(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?country=gb&limit=1`);
    const name = d?.content?.[0]?.company?.name;
    if (!name || !strictNamesMatch(name, org)) return null;
    return { ats: 'smartrecruiters', slug: d.content[0].company.identifier || slug, boardName: name };
  },
  async (slug, org) => {
    const d = await getJson(`https://${slug}.recruitee.com/api/offers/`);
    const name = d?.offers?.[0]?.company_name;
    if (!name || !strictNamesMatch(name, org)) return null;
    return { ats: 'recruitee', slug, boardName: name };
  },
  async (slug, org) => {
    const xml = await getText(`https://${slug}.jobs.personio.de/xml?language=en`);
    const name = xml && xmlBlocks(xml, 'position').map(p => xmlTag(p, 'subcompany')).find(Boolean);
    if (!name || !strictNamesMatch(name, org)) return null;
    return { ats: 'personio', slug, boardName: name };
  },
  async (slug, org) => {
    const xml = await getText(`https://${slug}.teamtailor.com/jobs.rss`);
    if (!xml || !xmlBlocks(xml, 'item').length) return null;
    const name = xmlTag(xml, 'title');
    if (!name || !strictNamesMatch(name, org)) return null;
    return { ats: 'teamtailor', slug, boardName: name };
  },
  // Pinpoint doesn't return a company name, so only accept an exact full-name slug with live jobs.
  async (slug, org, exact) => {
    if (!exact) return null;
    const d = await getJson(`https://${slug}.pinpointhq.com/postings.json`);
    if (!d || !Array.isArray(d.data) || !d.data.length) return null;
    return { ats: 'pinpoint', slug, boardName: null };
  },
];

export async function checkOrg(org) {
  const cands = slugCandidates(org);
  const fulls = new Set(splitTA(org).flatMap(p => [normName(p), strictNorm(p)]).map(x => x.replace(/ /g, '')));
  for (const slug of cands) {
    const exact = fulls.has(slug) && slug.length >= 5;
    const hits = await Promise.all(CHECKS.map(check => check(slug, org, exact).catch(() => null)));
    const hit = hits.find(Boolean);
    if (hit) return hit;
  }
  return null;
}

// Runs fn over items, n at a time, until the time budget runs out. Returns how many were started (all finish).
async function pool(items, n, fn, deadline) {
  const results = [];
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length && Date.now() < deadline) { const idx = i++; results[idx] = await fn(items[idx]); }
  }));
  return { results: results.filter(Boolean), done: i };
}

function displayName(org, boardName) {
  if (boardName) return boardName.trim();
  const ta = org.split(/\bt\/a\b|\btrading as\b/i);
  const base = (ta.length > 1 ? ta[ta.length - 1] : org).trim();
  return base.replace(/\b(limited|ltd\.?|plc|llp)\s*$/i, '').trim();
}

async function main() {
  const page = await (await fetch(REGISTER_PAGE, { headers: { 'User-Agent': UA } })).text();
  const link = page.match(/https:\/\/assets\.publishing\.service\.gov\.uk\/[^"']+\.csv/);
  if (!link) throw new Error('Register CSV link not found');
  const rows = parseCsv(await (await fetch(link[0], { headers: { 'User-Agent': UA } })).text());
  const header = rows[0].map(h => h.trim().toLowerCase());
  const iName = header.findIndex(h => h.startsWith('organisation'));
  const iRoute = header.findIndex(h => h === 'route');
  const sponsors = new Set();
  for (const r of rows.slice(1)) if (/skilled worker/i.test(r[iRoute] || '') && (r[iName] || '').trim()) sponsors.add(r[iName].trim());
  const rank = (o) => { const l = o.toLowerCase(); return LOW_PRIORITY.test(l) ? 2 : HIGH_PRIORITY.test(l) ? 0 : 1; };
  const all = [...sponsors].sort((a, b) => (rank(a) - rank(b)) || a.localeCompare(b));

  const statePath = path.join(DATA, 'discovery-state.json');
  let state = { cursor: 0, rounds: 0, checked: 0, found: 0 };
  try { state = { ...state, ...JSON.parse(await readFile(statePath, 'utf8')) }; } catch {}

  const companiesPath = path.join(DATA, 'companies.json');
  const file = JSON.parse(await readFile(companiesPath, 'utf8'));
  // Remove earlier automatic finds that don't pass the stricter name check.
  const before = file.companies.length;
  file.companies = file.companies.filter(c => !(c.auto && NAME_CHECKED.has(c.ats) && !strictNamesMatch(c.name, c.registerName || '')));
  const removed = before - file.companies.length;
  if (removed) console.log(`Removed ${removed} automatic finds that failed the stricter name check.`);
  const known = new Set(file.companies.map(c => `${c.ats || ''}:${c.slug}`));
  const knownReg = new Set(file.companies.map(c => normName(c.registerName || '')).filter(Boolean));

  if (state.orderVersion !== ORDER_VERSION) { state.cursor = 0; state.orderVersion = ORDER_VERSION; }
  if (state.cursor >= all.length) { state.cursor = 0; state.rounds++; }
  const deadline = Date.now() + TIME_BUDGET_MS;
  const slice = all.slice(state.cursor, state.cursor + BATCH);
  const { results: hits, done } = await pool(slice, CONCURRENCY,
    async (org) => ({ org, hit: knownReg.has(normName(org)) ? null : await checkOrg(org) }), deadline);

  let added = 0;
  for (const { org, hit } of hits) {
    if (!hit) continue;
    const key = `${hit.ats}:${hit.slug}`;
    if (known.has(key)) continue;
    known.add(key);
    file.companies.push({ name: displayName(org, hit.boardName), slug: hit.slug, ats: hit.ats, registerName: org, auto: true });
    added++;
  }

  state.cursor += done;
  state.checked += done;
  state.found += added;
  state.total = all.length;
  state.lastRun = new Date().toISOString();
  await writeFile(companiesPath, JSON.stringify(file, null, 2));
  await writeFile(statePath, JSON.stringify(state, null, 1));
  console.log(`Checked ${done} sponsors (${state.cursor}/${all.length}); added ${added} companies.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(e); process.exit(1); });
}
