// The README and the data licence carry REVIEW item 76's lines word for word (C1, C4, C6, C7).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const readme = readFileSync(path.join(root, 'README.md'), 'utf8');
const dataLicence = readFileSync(path.join(root, 'data', 'LICENSE.md'), 'utf8');
const plain = (s) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'); // a link around words does not change the words

const C1 = '**Licence.** The code in this repository is MIT-licensed. The files in `data/`, `new-today.md` and `feed.xml` are our own selection and arrangement of public job postings, plus the dates on which our daily run saw them. To the extent we hold any rights in them, we dedicate them to the public domain under CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/). The job postings themselves belong to the employers who published them: we hold no rights in them and grant none. Each row links to the original posting, which is the source of truth.';
const C4 = 'This repository is not affiliated with, endorsed by or sponsored by Greenhouse, Lever, Ashby or any employer listed in it. Company names are used only to say whose public job board a row comes from. Names and trademarks belong to their owners.';
const C6 = '**Removal.** Are you an employer listed here and want your board left out? Open an issue or write to info@aemon.cz. Within 7 days we take your board out of the current files and stop reading it. Earlier files stay in the repository\'s history; if you need those removed too, say so in your request.';
const C7_MADE = 'Made by Aemon with ATS Jobs Scraper, a paid, pay-per-use Apify Actor that we publish. The files here are free; running the Actor yourself is paid.';
const C7_DATES = '`firstSeen` and `lastSeen` are the days our daily run saw the posting, not the employer\'s dates. Postings change. The linked original is the source of truth.';

test('C1, C4, C6, C7: the lines are in the README word for word', () => {
    for (const line of [C1, C4, C6, C7_MADE, C7_DATES]) assert.ok(plain(readme).includes(line), line.slice(0, 60));
});

test('C1: the data licence note holds the licence line; the code licence is MIT', () => {
    assert.ok(dataLicence.includes(C1));
    assert.match(readFileSync(path.join(root, 'LICENSE'), 'utf8'), /^MIT License/);
});

test('the README links the Actor and the alert template, and holds no REVIEW placeholder, price or "official"', () => {
    assert.ok(readme.includes('https://apify.com/aemon/ats-jobs-scraper'));
    assert.ok(readme.includes('https://github.com/aemon-cz/ats-jobs-alert'));
    assert.doesNotMatch(readme, /<<REVIEW:/);
    assert.doesNotMatch(readme, /\$\s?\d|\bper 1,000\b|\bofficial\b|\bpartner\b/i);
});
