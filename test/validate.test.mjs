// Tests of scripts/validate.mjs. Made-up companies on the real vendor hosts; the links lead nowhere. No network.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
    BASE_FIELDS, FILE_LIMITS, POSTING_HOSTS, SALARY_FIELDS, parseCsv, parseXml, postingUrlProblem, titleScreenReason, validateFiles,
} from '../scripts/validate.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIELDS = [...BASE_FIELDS, ...SALARY_FIELDS];
const DAY = '2027-01-07';

const role = (over = {}) => ({
    company: 'Example Labs', vendor: 'ashby', board: 'example-labs', jobId: '7d1e4b2c-88a0-4f7e-b5d6-0a1b2c3d4e5f', title: 'Data Engineer',
    department: 'Engineering', team: 'Data', location: 'Berlin, Germany', remote: false, workplaceType: 'hybrid', employmentType: 'Full-time',
    postedAt: '2027-01-06T09:00:00.000Z', url: 'https://jobs.ashbyhq.com/example-labs/7d1e4b2c-88a0-4f7e-b5d6-0a1b2c3d4e5f',
    firstSeen: DAY, lastSeen: DAY, salaryMin: 70000, salaryMax: 90000, salaryCurrency: 'EUR', salaryPeriod: 'year', ...over,
});
const ROLES = [
    role(),
    role({ company: 'Example Robotics', vendor: 'greenhouse', board: 'examplerobotics', jobId: '4012345', title: 'Senior .NET Engineer', team: null,
        workplaceType: null, remote: null, url: 'https://job-boards.greenhouse.io/examplerobotics/jobs/4012345', firstSeen: '2027-01-02',
        salaryMin: null, salaryMax: null, salaryCurrency: null, salaryPeriod: null }),
    role({ company: 'Example Analytics', vendor: 'lever', board: 'example-analytics', jobId: '0f3c2a91-5b7e-4d8a-9c11-2e6f7a8b9c01', title: '+ Analytics Engineer',
        url: 'https://jobs.lever.co/example-analytics/0f3c2a91-5b7e-4d8a-9c11-2e6f7a8b9c01', remote: true, workplaceType: 'remote' }),
];

const cell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (typeof v !== 'number' && typeof v !== 'boolean' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
};
const json = (roles, extra = {}) => `${JSON.stringify({ updated: DAY, roles, ...extra })}\n`;
const csv = (roles, header = FIELDS) => `${[header.map(cell).join(','), ...roles.map((r) => header.map((f) => cell(r[f])).join(','))].join('\n')}\n`;
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const feed = (roles) => ['<?xml version="1.0" encoding="UTF-8"?>', '<rss version="2.0">', '<channel>', '<title>New today</title>',
    '<link>https://github.com/aemon-cz/ats-open-roles</link>', '<description>Test &amp; more</description>',
    ...roles.map((r) => `<item><title>${xml(`${r.company}: ${r.title}`)}</title><link>${xml(r.url)}</link><guid isPermaLink="false">x:${r.jobId}</guid><category>${r.vendor}</category></item>`),
    '</channel>', '</rss>', ''].join('\n');
const md = (roles, day = DAY) => [`# New open roles: ${day}`, '', ...roles.map((r) => `| ${r.company} | [${r.title}](${r.url}) |`), ''].join('\n');
const good = (roles = ROLES) => ({ 'latest.json': json(roles), 'latest.csv': csv(roles), 'new-today.md': md(roles.slice(0, 1)), 'feed.xml': feed(roles.slice(0, 1)) });
const opts = { maxJobs: 10 };

test('good files pass', () => {
    assert.deepEqual(validateFiles(good(), opts), []);
});

test('the base columns without the salary block pass too', () => {
    const plain = ROLES.map((r) => Object.fromEntries(BASE_FIELDS.map((f) => [f, r[f]])));
    assert.deepEqual(validateFiles({ ...good(plain), 'latest.csv': csv(plain, BASE_FIELDS) }, opts), []);
});

test('a bad host is rejected in each file', () => {
    const bad = [role({ url: 'https://careers.example.com/jobs/1' })];
    const files = { 'latest.json': json(bad), 'latest.csv': csv(bad), 'new-today.md': md(bad), 'feed.xml': feed(bad) };
    const errors = validateFiles(files, opts);
    for (const where of ['latest.json role 1', 'latest.csv row 2', 'feed.xml item 1', 'new-today.md: link']) {
        assert.ok(errors.some((e) => e.startsWith(where) && /host not allowed/.test(e)), `${where}: ${errors.join(' | ')}`);
    }
});

test('a posting link must be on its own vendor\'s host, https, without port or credentials', () => {
    assert.equal(postingUrlProblem('https://jobs.lever.co/x/1', 'lever'), null);
    assert.match(postingUrlProblem('https://jobs.lever.co/x/1', 'ashby'), /host not allowed/);
    assert.match(postingUrlProblem('http://jobs.lever.co/x/1', 'lever'), /https/);
    assert.match(postingUrlProblem('https://jobs.lever.co:443/x/1', 'lever'), /port/);
    assert.match(postingUrlProblem('https://u:p@jobs.lever.co/x/1', 'lever'), /credentials/);
    assert.match(postingUrlProblem('https://api.lever.co/v0/postings/x', 'lever'), /host not allowed/);
    assert.match(postingUrlProblem('https://jobs.lever.co.evil.example/x', 'lever'), /host not allowed/);
});

test('a wrong CSV header is rejected: an unknown column, a missing one, another order', () => {
    const extra = validateFiles({ ...good(), 'latest.csv': csv(ROLES, [...FIELDS, 'applyUrl']) }, opts);
    assert.ok(extra.some((e) => e === 'latest.csv: unknown column "applyUrl"'), extra.join(' | '));
    const missing = validateFiles({ ...good(), 'latest.csv': csv(ROLES, FIELDS.filter((f) => f !== 'team')) }, opts);
    assert.ok(missing.some((e) => /header is not exactly/.test(e)), missing.join(' | '));
    const order = validateFiles({ ...good(), 'latest.csv': csv(ROLES, [FIELDS[1], FIELDS[0], ...FIELDS.slice(2)]) }, opts);
    assert.ok(order.some((e) => /header is not exactly/.test(e)), order.join(' | '));
});

test('an unknown key in latest.json is rejected, at the top and in a role', () => {
    const top = validateFiles({ ...good(), 'latest.json': json(ROLES, { source: 'x' }) }, opts);
    assert.ok(top.includes('latest.json: unknown key "source"'), top.join(' | '));
    const inRole = validateFiles({ ...good(), 'latest.json': json([{ ...ROLES[0], descriptionText: 'Contact Jane' }, ...ROLES.slice(1)]) }, opts);
    assert.ok(inRole.includes('latest.json role 1: unknown key "descriptionText"'), inRole.join(' | '));
});

test('an oversized file is rejected', () => {
    const big = `${json(ROLES).trimEnd()}${' '.repeat(FILE_LIMITS['latest.json'])}\n`;
    const errors = validateFiles({ ...good(), 'latest.json': big }, opts);
    assert.ok(errors.some((e) => /^latest\.json is \d+ bytes, over its limit of 6000000$/.test(e)), errors.join(' | '));
    const small = validateFiles(good(), { ...opts, limits: { ...FILE_LIMITS, 'feed.xml': 100 } });
    assert.ok(small.some((e) => /^feed\.xml is \d+ bytes, over its limit of 100$/.test(e)), small.join(' | '));
});

test('a title with an e-mail address is rejected in every file', () => {
    const bad = [role({ title: 'Recruiter, write to jane.doe@example.com' })];
    const files = { 'latest.json': json(bad), 'latest.csv': csv(bad), 'new-today.md': md(bad), 'feed.xml': feed(bad) };
    const errors = validateFiles(files, opts);
    assert.ok(errors.some((e) => e.startsWith('latest.json role 1: the title fails the title screen (at)')), errors.join(' | '));
    assert.ok(errors.some((e) => e.startsWith('latest.csv row 2: the title fails the title screen (at)')), errors.join(' | '));
    assert.ok(errors.some((e) => e.startsWith('feed.xml item 1: the title fails the title screen (at)')), errors.join(' | '));
    assert.ok(errors.includes('new-today.md holds an "@"'), errors.join(' | '));
});

test('the title screen: each C3 case, and titles that pass', () => {
    assert.equal(titleScreenReason('Talent Partner @ Example'), 'at');
    assert.equal(titleScreenReason('Recruiter, write to [email removed]'), 'masked');
    assert.equal(titleScreenReason('Engineer https://x.example/apply'), 'url');
    assert.equal(titleScreenReason('Engineer (apply at example.com/jobs)'), 'url');
    assert.equal(titleScreenReason('Engineer, see www.example.org'), 'url');
    assert.equal(titleScreenReason('Support Engineer, Req 1234567'), 'digits');
    assert.equal(titleScreenReason('Call +44 20 7946 0958'), 'digits');
    assert.equal(titleScreenReason('Sourcer, see LinkedIn'), 'profile');
    assert.equal(titleScreenReason('Book a call on calendly'), 'profile');
    assert.equal(titleScreenReason('Ping lnkd.in/abc'), 'profile');
    for (const ok of ['Senior .NET Engineer', 'ASP.NET/C# Developer', 'Node.js Engineer', 'Intern 2026-2027', 'Engineer II (Level 4)', 'Analyst, 123456']) {
        assert.equal(titleScreenReason(ok), null, ok);
    }
});

test('D2: salary numbers without a period are rejected in JSON and CSV; with a period, or all empty, they pass', () => {
    const noPeriod = [role({ salaryPeriod: null })];
    const files = { ...good(noPeriod), 'new-today.md': md([]), 'feed.xml': feed([]) };
    const errors = validateFiles(files, opts);
    assert.ok(errors.includes('latest.json role 1: salary numbers without a salaryPeriod'), errors.join(' | '));
    assert.ok(errors.includes('latest.csv row 2: salary numbers without a salaryPeriod'), errors.join(' | '));
    const onlyMax = validateFiles({ ...good([role({ salaryMin: null, salaryPeriod: null })]), 'new-today.md': md([]), 'feed.xml': feed([]) }, opts);
    assert.ok(onlyMax.includes('latest.json role 1: salary numbers without a salaryPeriod'), onlyMax.join(' | '));
    assert.deepEqual(validateFiles({ ...good([role({ salaryPeriod: 'hour', salaryMin: 25, salaryMax: 35, salaryCurrency: 'USD' })]), 'new-today.md': md([]), 'feed.xml': feed([]) }, opts), []);
    const none = role({ salaryMin: null, salaryMax: null, salaryCurrency: null, salaryPeriod: null });
    assert.deepEqual(validateFiles({ ...good([none]), 'new-today.md': md([]), 'feed.xml': feed([]) }, opts), []);
});

test('N1: the posting hosts are exactly these; an added host fails here', () => {
    assert.deepEqual(POSTING_HOSTS, {
        greenhouse: ['boards.greenhouse.io', 'job-boards.greenhouse.io'],
        lever: ['jobs.lever.co'],
        ashby: ['jobs.ashbyhq.com'],
    });
    assert.ok(Object.isFrozen(POSTING_HOSTS) && Object.values(POSTING_HOSTS).every(Object.isFrozen));
});

test('more roles than MAX_JOBS are rejected', () => {
    const errors = validateFiles(good(), { maxJobs: 2 });
    assert.ok(errors.includes('latest.json has 3 roles, more than MAX_JOBS (2)'), errors.join(' | '));
    assert.ok(errors.includes('latest.csv has 3 rows, more than MAX_JOBS (2)'), errors.join(' | '));
});

test('files that do not agree are rejected', () => {
    const fewer = validateFiles({ ...good(), 'latest.csv': csv(ROLES.slice(0, 2)) }, opts);
    assert.ok(fewer.includes('latest.csv has 2 rows but latest.json 3 roles'), fewer.join(' | '));
    const other = role({ jobId: 'zzz', url: 'https://jobs.ashbyhq.com/example-labs/zzz' });
    const stray = validateFiles({ ...good(), 'feed.xml': feed([other]) }, opts);
    assert.ok(stray.some((e) => /feed\.xml links 1 posting/.test(e)), stray.join(' | '));
    const day = validateFiles({ ...good(), 'new-today.md': md([], '2027-01-06') }, opts);
    assert.ok(day.some((e) => /new-today\.md is of 2027-01-06/.test(e)), day.join(' | '));
});

test('a missing, empty or non-UTF-8 file is rejected', () => {
    const files = good();
    delete files['feed.xml'];
    assert.ok(validateFiles(files, opts).includes('feed.xml is missing'));
    assert.ok(validateFiles({ ...good(), 'new-today.md': '' }, opts).includes('new-today.md is empty'));
    assert.ok(validateFiles({ ...good(), 'new-today.md': Buffer.from([0x23, 0xff, 0xfe]) }, opts).includes('new-today.md is not UTF-8'));
});

test('RSS must be well-formed XML', () => {
    const f = good()['feed.xml'];
    for (const broken of [f.replace('</channel>', ''), f.replace('Test &amp; more', 'Test & more'), f.replace('<rss version="2.0">', '<!DOCTYPE x [<!ENTITY a "b">]><rss version="2.0">'),
        f.replace('</rss>', '</rss><rss/>'), f.replace('<title>New today</title>', '<title>New <b>today</title></b>')]) {
        const errors = validateFiles({ ...good(), 'feed.xml': broken }, opts);
        assert.ok(errors.some((e) => e.startsWith('feed.xml is not well-formed XML')), errors.join(' | '));
    }
    assert.equal(parseXml('<a x="1"><b>t&lt;</b><c/></a>').children[0].text, 't<');
    const wrongRoot = validateFiles({ ...good(), 'feed.xml': '<feed version="2.0"><channel/></feed>' }, opts);
    assert.ok(wrongRoot.includes('feed.xml: the root is not <rss version="2.0">'), wrongRoot.join(' | '));
});

test('CSV parsing follows RFC 4180', () => {
    assert.deepEqual(parseCsv('"a","b ""q""",c\n"x\ny",,z\n'), [['a', 'b "q"', 'c'], ['x\ny', '', 'z']]);
    assert.throws(() => parseCsv('"a\n'));
});

test('the command line: exit 0 for good files, 1 for a bad one', async () => {
    const run = promisify(execFile);
    const dir = await mkdtemp(path.join(tmpdir(), 'validate-'));
    for (const [k, v] of Object.entries(good())) await writeFile(path.join(dir, k), v);
    const ok = await run(process.execPath, [path.join(here, '..', 'scripts', 'validate.mjs'), dir], { env: { ...process.env, MAX_JOBS: '10' } });
    assert.match(ok.stdout, /Validation passed/);
    await writeFile(path.join(dir, 'latest.csv'), csv(ROLES, [...FIELDS, 'applyUrl']));
    await assert.rejects(run(process.execPath, [path.join(here, '..', 'scripts', 'validate.mjs'), dir]), (err) => err.code === 1 && /unknown column "applyUrl"/.test(err.stderr));
});

// GitHub may drop a scheduled run, so one try a day is not enough. Too early would fetch yesterday's files, minute 0 is the busiest.
test('the schedule: several tries a day, after the helper (05:10 UTC), before 10:00 UTC, never on the full hour', async () => {
    const wf = await readFile(path.join(here, '..', '.github', 'workflows', 'update.yml'), 'utf8');
    const tries = [...wf.matchAll(/^ {4}- cron: "(\d+) (\d+) \* \* \*"$/gm)].map((m) => ({ minute: Number(m[1]), hour: Number(m[2]) }));
    assert.equal(tries.length, (wf.match(/cron:/g) || []).length, 'every cron line is a plain daily time');
    assert.ok(tries.length >= 2, 'at least two tries a day');
    for (const t of tries) assert.ok(t.minute > 0 && t.hour >= 6 && t.hour < 10, `${t.hour}:${t.minute}`);
    assert.match(wf, /if git diff --cached --quiet; then\n\s+echo "No change since the last commit\."; exit 0/, 'a second try with the same files does nothing');
});

test('the workflow: write permission on contents only, no secrets, only the four paths, the validator before the commit', async () => {
    const wf = await readFile(path.join(here, '..', '.github', 'workflows', 'update.yml'), 'utf8');
    assert.match(wf, /^permissions:\n {2}contents: write\n\n/m);
    assert.doesNotMatch(wf, /secrets\./);
    assert.match(wf, /workflow_dispatch/);
    assert.match(wf, /uses: actions\/checkout@[0-9a-f]{40}[^\n]*\n {8}with:\n(?: {10}#[^\n]*\n)* {10}ref: \$\{\{ github\.ref \}\}\n/, 'a run that waited starts from the newest commit');
    assert.ok(wf.indexOf('node scripts/validate.mjs incoming') < wf.indexOf('git commit'));
    assert.match(wf, /git add -- data\/latest\.json data\/latest\.csv new-today\.md feed\.xml\n/);
    for (const key of ['latest.json', 'latest.csv', 'new-today.md', 'feed.xml']) assert.ok(wf.includes(key));
    assert.match(wf, /https:\/\/api\.apify\.com\/v2\/key-value-stores\/\$\{STORE_ID\}\/records\/\$\{key\}/);
});
