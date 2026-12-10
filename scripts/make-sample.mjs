// Writes clearly-labelled SAMPLE jobs so the site has something to show before the first daily run.
// The daily robot replaces data/jobs.json with real jobs.
import { writeFile, readFile } from 'node:fs/promises';
const rules = JSON.parse(await readFile(new URL('../data/rules.json', import.meta.url), 'utf8'));
const b = (c) => ({ standard: Math.max(rules.codes[c].goingRate, rules.generalThreshold), newEntrant: Math.max(rules.codes[c].newEntrantRate, rules.newEntrantThreshold) });
const d = (n) => new Date(Date.now() - n * 864e5).toISOString();
const mk = (title, company, location, code, salaryMin, verdict, days) => ({
  id: 'sample-' + title, title, company, location, url: 'https://example.com', posted: d(days), salaryMin, code,
  codeName: rules.codes[code].name, codeStatus: rules.codes[code].status, tslUntil: rules.codes[code].tslUntil || null,
  bars: b(code), verdict, sponsor: { name: company.toUpperCase() + ' LIMITED', rating: 'Worker (A rating)', match: 'exact' }, source: 'sample',
});
const jobs = [
  mk('Content Marketing Manager', 'Sample Fintech', 'London, UK', '2432', 55000, 'meets', 0),
  mk('Social Media Manager', 'Sample Studio', 'Manchester, UK', '2493', 42000, 'meets', 1),
  mk('Product Marketing Manager', 'Sample Software', 'London · Remote (UK)', '2432', 38000, 'new_entrant', 2),
  mk('Marketing Executive', 'Sample Retail', 'Birmingham, UK', '3554', 42500, 'meets', 3),
  mk('PR & Communications Manager', 'Sample Health', 'London, UK', '2493', 35000, 'new_entrant', 4),
  mk('Growth Marketing Lead', 'Sample AI', 'London, UK', '2432', null, 'no_salary', 1),
  mk('Brand Designer', 'Sample Agency', 'Bristol, UK', '2142', null, 'no_salary', 5),
];
await writeFile(new URL('../data/jobs.json', import.meta.url), JSON.stringify({ generatedAt: new Date().toISOString(), rulesChecked: rules.lastChecked, demo: true, jobs }, null, 1));
console.log('Sample jobs written:', jobs.length);
