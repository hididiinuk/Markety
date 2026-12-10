# Markety

A free board of UK marketing jobs that can actually sponsor a Skilled Worker visa.

A job only appears when it passes three checks:

1. **The company is a licensed sponsor.** It is matched against the Home Office register of licensed sponsors, downloaded every day.
2. **The job type still qualifies.** The likely occupation code is estimated from the job title and checked against the current rules.
3. **The salary is high enough.** It must meet the threshold for that code. Roles that only meet the lower new entrant rate are tagged 🎓. Roles with no salary listed are shown separately.

Jobs come straight from employers' public careers pages, and every listing links back to the original ad. Markety reads eleven hiring systems: Greenhouse, Ashby, Lever (UK and EU), Workable, SmartRecruiters, Teamtailor, Pinpoint, Recruitee, Personio, and, for big employers, Workday and Oracle.

It can also take marketing jobs from Adzuna, a job-search service, once a free Adzuna key is added (see below). Adzuna jobs go through exactly the same three checks, recruitment-agency ads are left out, and each one is labelled "Found on Adzuna" as Adzuna's terms require.

Every 3 hours it also works through the sponsor register looking for more companies with careers pages on those systems, starting with the kinds of company most likely to hire marketers. New finds join the board on the next run.

*General information, not legal advice.*

## How it's organised

| File | What it does |
|---|---|
| `index.html` | The website |
| `data/rules.json` | Job codes, going rates and thresholds. Edit this when the rules change. |
| `data/companies.json` | The companies checked every day. Add more here. |
| `data/big-companies.json` | Big employers on Workday or Oracle (banks, retailers, brands). Add more here. |
| `data/resources.json` | The Resources page |
| `data/config.json` | Site name and newsletter address |
| `data/jobs.json` | Today's jobs (written automatically, don't edit) |
| `data/run-log.json` | What the last update found and any problems (written automatically) |
| `scripts/update.mjs` | The daily robot |
| `scripts/discover.mjs` | Finds more sponsor companies to check |
| `.github/workflows/update.yml` | Runs the robot every morning |

## Sources

- [Register of licensed sponsors: workers](https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers)
- [Immigration Rules: Appendix Skilled Occupations](https://www.gov.uk/guidance/immigration-rules/immigration-rules-appendix-skilled-occupations)

## Turning on Adzuna

1. Sign up for a free key at https://developer.adzuna.com/signup. You get an "Application ID" and an "Application Key".
2. In this GitHub project, go to Settings > Secrets and variables > Actions > New repository secret.
3. Add a secret named `ADZUNA_APP_ID` with your Application ID, then another named `ADZUNA_APP_KEY` with your Application Key.

The next update picks them up. Markety asks Adzuna for jobs once a day, so it stays well inside Adzuna's free limits. If Markety ever charges for anything, Adzuna's terms require a licence from them first.
