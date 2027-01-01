#!/usr/bin/env node
// Checks the four files fetched from the public key-value store BEFORE anything is committed. No dependencies.
//
//   node scripts/validate.mjs <folder with latest.json, latest.csv, new-today.md, feed.xml>
//
// Exit 0: all four files pass. Exit 1: at least one problem; nothing may be committed.
// Checks: each file is UTF-8 and under its size limit; latest.json parses and holds only the allowed fields (an exact
// allow-list, REVIEW item 76 C2) and at most MAX_JOBS roles; the CSV header is exactly the allowed columns; feed.xml is
// well-formed RSS 2.0; salary numbers only with their period (REVIEW item 82 D2); every posting link is https on its vendor's host; no title fails the title screen (C3); the files
// agree with each other.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FILE_KEYS = Object.freeze(['latest.json', 'latest.csv', 'new-today.md', 'feed.xml']);
export const FILE_LIMITS = Object.freeze({ 'latest.json': 6_000_000, 'latest.csv': 4_000_000, 'new-today.md': 500_000, 'feed.xml': 1_000_000 });
export const BASE_FIELDS = Object.freeze([
    'company', 'vendor', 'board', 'jobId', 'title', 'department', 'team', 'location', 'remote', 'workplaceType',
    'employmentType', 'postedAt', 'url', 'firstSeen', 'lastSeen',
]);
export const SALARY_FIELDS = Object.freeze(['salaryMin', 'salaryMax', 'salaryCurrency', 'salaryPeriod']);
export const POSTING_HOSTS = Object.freeze({
    greenhouse: Object.freeze(['boards.greenhouse.io', 'job-boards.greenhouse.io']),
    lever: Object.freeze(['jobs.lever.co']),
    ashby: Object.freeze(['jobs.ashbyhq.com']),
});
const ALL_HOSTS = Object.values(POSTING_HOSTS).flat();
const VENDORS = Object.keys(POSTING_HOSTS);
const WORKPLACE_TYPES = ['remote', 'hybrid', 'onsite'];
const SALARY_PERIODS = ['year', 'month', 'week', 'day', 'hour'];
const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,99}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const MAX_LEN = { company: 200, title: 300, department: 200, team: 200, location: 400, employmentType: 100, jobId: 100, url: 500 };
const MAX_ERRORS = 30;

// ---------- the screens (the same rules as the helper's src/screen.js; a test there keeps them equal) ----------

const MARKERS = ['[email removed]', '[phone removed]', '[profile link removed]'];
const AT_RE = /[@\uff20]/;
const PROFILE_RE = /linkedin|calendly|lnkd\.in/i;
const SCHEME_RE = /(?:^|[^a-z0-9])[a-z][a-z0-9+.-]*:\/\/|\b(?:mailto|tel):/i;
const WWW_RE = /(?:^|[^a-z0-9-])www\./i;
const BARE_DOMAIN_RE = /(?<![a-z0-9.-])((?:[a-z0-9-]+\.)+)(com|net|org|io|co|ai|dev|app|me|ly|gl|to|us|uk|de|eu|info|biz|xyz|link|page|site|jobs|careers)\/(?=\S)/gi;
const TECH_NAMES = new Set(['asp.', 'ado.', 'vb.']);
const DIGIT_RUN_RE = /[+(]?\d(?:[ \u00a0().\/\u2010-\u2015-]*\d)*/g;
const YEAR_RE = /^(?:19|20)\d\d$/;
const hasMarker = (t) => MARKERS.some((m) => t.toLowerCase().includes(m));
function hasUrl(t) {
    if (SCHEME_RE.test(t) || WWW_RE.test(t)) return true;
    for (const m of t.matchAll(BARE_DOMAIN_RE)) if (!TECH_NAMES.has(m[1].toLowerCase())) return true;
    return false;
}
function hasLongDigitRun(t) {
    for (const m of t.matchAll(DIGIT_RUN_RE)) {
        const groups = m[0].split(/\D+/).filter(Boolean);
        if (groups.join('').length >= 7 && !groups.every((g) => YEAR_RE.test(g))) return true;
    }
    return false;
}
export function titleScreenReason(title) {
    if (typeof title !== 'string') return null;
    const t = title.normalize('NFKC');
    if (AT_RE.test(t)) return 'at';
    if (hasMarker(t)) return 'masked';
    if (PROFILE_RE.test(t)) return 'profile';
    if (hasUrl(t)) return 'url';
    if (hasLongDigitRun(t)) return 'digits';
    return null;
}
export function contactScreenReason(text) {
    if (typeof text !== 'string') return null;
    const t = text.normalize('NFKC');
    if (AT_RE.test(t)) return 'at';
    if (hasMarker(t)) return 'masked';
    if (PROFILE_RE.test(t)) return 'profile';
    if (SCHEME_RE.test(t) || WWW_RE.test(t)) return 'url';
    return null;
}

/** The problem with a posting link, or null: https, no credentials, no port, a host of its vendor. */
export function postingUrlProblem(url, vendor) {
    if (typeof url !== 'string' || url === '' || url.length > MAX_LEN.url) return 'missing or too long';
    let u;
    try {
        u = new URL(url);
    } catch {
        return 'not a URL';
    }
    if (u.protocol !== 'https:') return 'not https';
    if (u.username || u.password) return 'credentials in the URL';
    if (u.port || /^https:\/\/[^/?#]*:/i.test(url)) return 'a port in the URL';
    const hosts = vendor === undefined ? ALL_HOSTS : POSTING_HOSTS[vendor];
    if (!hosts) return `unknown vendor ${vendor}`;
    if (!hosts.includes(u.hostname.toLowerCase())) return `host not allowed: ${u.hostname}`;
    return null;
}

// ---------- shared checks of one role (JSON object or CSV row as strings) ----------

function checkRole(get, at, { updated }, errors) {
    const err = (m) => errors.push(`${at}: ${m}`);
    const str = (f, { required = false } = {}) => {
        const v = get(f);
        if (v === null || v === '') { if (required) err(`${f} is empty`); return null; }
        if (typeof v !== 'string') { err(`${f} is not text`); return null; }
        if (MAX_LEN[f] && v.length > MAX_LEN[f]) err(`${f} is longer than ${MAX_LEN[f]}`);
        return v;
    };
    const vendor = str('vendor', { required: true });
    if (vendor !== null && !VENDORS.includes(vendor)) err(`vendor "${vendor}" is not greenhouse, lever or ashby`);
    const board = str('board', { required: true });
    if (board !== null && !TOKEN_RE.test(board)) err('board is not a board name');
    str('jobId', { required: true });
    str('company', { required: true });
    const title = str('title', { required: true });
    const reason = titleScreenReason(title);
    if (reason) err(`the title fails the title screen (${reason})`);
    for (const f of ['company', 'department', 'team', 'location', 'employmentType']) {
        const v = str(f);
        const why = contactScreenReason(v);
        if (why) err(`${f} fails the contact screen (${why})`);
    }
    const url = str('url', { required: true });
    if (url !== null) {
        const p = postingUrlProblem(url, VENDORS.includes(vendor) ? vendor : undefined);
        if (p) err(`url: ${p}`);
    }
    const first = str('firstSeen', { required: true });
    const last = str('lastSeen', { required: true });
    if (first !== null && !DAY_RE.test(first)) err('firstSeen is not a day');
    if (last !== null && !DAY_RE.test(last)) err('lastSeen is not a day');
    if (first && last && (first > last || (updated && last > updated))) err('firstSeen, lastSeen and the file day are out of order');
    const posted = str('postedAt');
    if (posted !== null && !ISO_RE.test(posted)) err('postedAt is not an ISO time');
    const wt = str('workplaceType');
    if (wt !== null && !WORKPLACE_TYPES.includes(wt)) err(`workplaceType "${wt}" is not allowed`);
    return { vendor, board, jobId: get('jobId'), url };
}

// ---------- latest.json ----------

export function validateLatestJson(text, { maxJobs }) {
    const errors = [];
    let obj;
    try {
        obj = JSON.parse(text);
    } catch (e) {
        return { errors: [`latest.json does not parse: ${e.message}`], roles: [] };
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { errors: ['latest.json is not an object'], roles: [] };
    for (const k of Object.keys(obj)) if (k !== 'updated' && k !== 'roles') errors.push(`latest.json: unknown key "${k}"`);
    if (!DAY_RE.test(obj.updated)) errors.push('latest.json: "updated" is not a day');
    if (!Array.isArray(obj.roles)) return { errors: [...errors, 'latest.json: "roles" is not a list'], roles: [] };
    if (obj.roles.length > maxJobs) errors.push(`latest.json has ${obj.roles.length} roles, more than MAX_JOBS (${maxJobs})`);
    const allowed = new Set([...BASE_FIELDS, ...SALARY_FIELDS]);
    const keys = new Set();
    obj.roles.forEach((r, i) => {
        const at = `latest.json role ${i + 1}`;
        if (!r || typeof r !== 'object' || Array.isArray(r)) { errors.push(`${at}: not an object`); return; }
        for (const k of Object.keys(r)) if (!allowed.has(k)) errors.push(`${at}: unknown key "${k}"`);
        for (const k of BASE_FIELDS) if (!Object.hasOwn(r, k)) errors.push(`${at}: missing key "${k}"`);
        const salary = SALARY_FIELDS.filter((k) => Object.hasOwn(r, k)).length;
        if (salary !== 0 && salary !== SALARY_FIELDS.length) errors.push(`${at}: the salary fields come all four or none`);
        if (r.remote !== null && typeof r.remote !== 'boolean') errors.push(`${at}: remote is not true, false or null`);
        for (const k of ['salaryMin', 'salaryMax']) if (r[k] !== undefined && r[k] !== null && !(typeof r[k] === 'number' && Number.isFinite(r[k]) && r[k] >= 0)) errors.push(`${at}: ${k} is not a number`);
        if (r.salaryCurrency != null && !/^[A-Z]{3}$/.test(r.salaryCurrency)) errors.push(`${at}: salaryCurrency is not a currency code`);
        if (r.salaryPeriod != null && !SALARY_PERIODS.includes(r.salaryPeriod)) errors.push(`${at}: salaryPeriod is not allowed`);
        if ((r.salaryMin != null || r.salaryMax != null) && r.salaryPeriod == null) errors.push(`${at}: salary numbers without a salaryPeriod`);
        const id = checkRole((f) => (r[f] === undefined ? null : r[f]), at, { updated: obj.updated }, errors);
        const key = `${id.vendor}:${String(id.board).toLowerCase()}:${id.jobId}`;
        if (keys.has(key)) errors.push(`${at}: the same posting twice (${key})`);
        keys.add(key);
    });
    return { errors, roles: obj.roles, updated: obj.updated };
}

// ---------- latest.csv ----------

/** RFC 4180: commas, double quotes, "" inside quotes, line breaks inside quotes. */
export function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let i = 0;
    let quoted = false;
    let any = false;
    while (i < text.length) {
        const c = text[i];
        if (quoted) {
            if (c === '"') {
                if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
                quoted = false; i++; continue;
            }
            cell += c; i++; continue;
        }
        if (c === '"') {
            if (cell !== '') throw new Error(`a quote inside an unquoted cell, row ${rows.length + 1}`);
            quoted = true; any = true; i++; continue;
        }
        if (c === ',') { row.push(cell); cell = ''; any = true; i++; continue; }
        if (c === '\r' && text[i + 1] === '\n') i++;
        if (c === '\n' || c === '\r') { row.push(cell); rows.push(row); row = []; cell = ''; any = false; i++; continue; }
        cell += c; any = true; i++;
    }
    if (quoted) throw new Error('an unclosed quote');
    if (any || cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
}

const unguard = (s) => (/^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s);

export function validateCsv(text, { maxJobs, updated = null }) {
    let rows;
    try {
        rows = parseCsv(text);
    } catch (e) {
        return { errors: [`latest.csv does not parse: ${e.message}`], rows: [] };
    }
    if (rows.length === 0) return { errors: ['latest.csv is empty'], rows: [] };
    const header = rows[0];
    const errors = [];
    const allowed = new Set([...BASE_FIELDS, ...SALARY_FIELDS]);
    for (const h of header) if (!allowed.has(h)) errors.push(`latest.csv: unknown column "${h}"`);
    const okHeader = [BASE_FIELDS, [...BASE_FIELDS, ...SALARY_FIELDS]].some((cols) => cols.length === header.length && cols.every((c, i) => c === header[i]));
    if (!okHeader) errors.push(`latest.csv: the header is not exactly the allowed columns (${BASE_FIELDS.join(',')}[,${SALARY_FIELDS.join(',')}])`);
    if (errors.length) return { errors, rows: [] };
    const body = rows.slice(1);
    if (body.length > maxJobs) errors.push(`latest.csv has ${body.length} rows, more than MAX_JOBS (${maxJobs})`);
    body.forEach((cells, i) => {
        const at = `latest.csv row ${i + 2}`;
        if (cells.length !== header.length) { errors.push(`${at}: ${cells.length} cells, not ${header.length}`); return; }
        const get = (f) => {
            const v = cells[header.indexOf(f)];
            return v === '' ? null : unguard(v);
        };
        if (!['true', 'false', ''].includes(cells[header.indexOf('remote')])) errors.push(`${at}: remote is not true, false or empty`);
        if (header.includes('salaryMin')) {
            for (const k of ['salaryMin', 'salaryMax']) if (get(k) !== null && !/^\d+(?:\.\d+)?$/.test(get(k))) errors.push(`${at}: ${k} is not a number`);
            if (get('salaryCurrency') !== null && !/^[A-Z]{3}$/.test(get('salaryCurrency'))) errors.push(`${at}: salaryCurrency is not a currency code`);
            if (get('salaryPeriod') !== null && !SALARY_PERIODS.includes(get('salaryPeriod'))) errors.push(`${at}: salaryPeriod is not allowed`);
            if ((get('salaryMin') !== null || get('salaryMax') !== null) && get('salaryPeriod') === null) errors.push(`${at}: salary numbers without a salaryPeriod`);
        }
        checkRole(get, at, { updated }, errors);
    });
    return { errors, rows: body, header };
}

// ---------- feed.xml ----------

export class XmlError extends Error {}
const XML_CHAR_BAD = /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
const ENTITY_RE = /&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/y;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXmlText(s, where) {
    let out = '';
    for (let i = 0; i < s.length;) {
        const amp = s.indexOf('&', i);
        if (amp < 0) { out += s.slice(i); break; }
        out += s.slice(i, amp);
        ENTITY_RE.lastIndex = amp;
        const m = ENTITY_RE.exec(s);
        if (!m) throw new XmlError(`a bare "&" in ${where}`);
        if (m[3]) out += NAMED[m[3]];
        else {
            const code = m[1] !== undefined ? Number(m[1]) : parseInt(m[2], 16);
            const ch = code <= 0x10ffff ? String.fromCodePoint(code) : '';
            if (!ch || XML_CHAR_BAD.test(ch)) throw new XmlError(`a character reference that XML does not allow in ${where}`);
            out += ch;
        }
        i = ENTITY_RE.lastIndex;
    }
    return out;
}

/** A small well-formedness parser: elements, attributes, text, CDATA, comments, processing instructions. No DOCTYPE. */
export function parseXml(text) {
    if (XML_CHAR_BAD.test(text)) throw new XmlError('a character XML does not allow');
    const NAME = /[A-Za-z_][A-Za-z0-9_.:-]*/y;
    const doc = { name: '#document', children: [] };
    const stack = [doc];
    let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
    let roots = 0;
    const fail = (m) => { throw new XmlError(`${m} (at character ${i})`); };
    const ws = () => { while (i < text.length && /\s/.test(text[i])) i++; };
    const name = () => {
        NAME.lastIndex = i;
        const m = NAME.exec(text);
        if (!m) fail('a name was expected');
        i = NAME.lastIndex;
        return m[0];
    };
    while (i < text.length) {
        const top = stack[stack.length - 1];
        if (text.startsWith('<?', i)) {
            const end = text.indexOf('?>', i + 2);
            if (end < 0) fail('an unclosed processing instruction');
            i = end + 2;
        } else if (text.startsWith('<!--', i)) {
            const end = text.indexOf('-->', i + 4);
            if (end < 0 || text.slice(i + 4, end).includes('--')) fail('a bad comment');
            i = end + 3;
        } else if (text.startsWith('<![CDATA[', i)) {
            const end = text.indexOf(']]>', i + 9);
            if (end < 0 || stack.length === 1) fail('a bad CDATA section');
            top.text += text.slice(i + 9, end);
            i = end + 3;
        } else if (text.startsWith('<!', i)) {
            fail('a DOCTYPE or other declaration, which is not allowed');
        } else if (text.startsWith('</', i)) {
            i += 2;
            const n = name();
            ws();
            if (text[i] !== '>') fail('">" was expected');
            i++;
            if (stack.length === 1 || top.name !== n) fail(`the closing tag </${n}> does not match`);
            stack.pop();
        } else if (text[i] === '<') {
            i++;
            const el = { name: name(), attrs: {}, children: [], text: '' };
            for (;;) {
                const before = i;
                ws();
                if (text.startsWith('/>', i)) { i += 2; el.selfClosed = true; break; }
                if (text[i] === '>') { i++; break; }
                if (i === before) fail('white space was expected between attributes');
                const an = name();
                ws();
                if (text[i] !== '=') fail('"=" was expected');
                i++;
                ws();
                const q = text[i];
                if (q !== '"' && q !== "'") fail('a quoted attribute value was expected');
                const end = text.indexOf(q, i + 1);
                if (end < 0) fail('an unclosed attribute value');
                const raw = text.slice(i + 1, end);
                if (raw.includes('<')) fail('"<" in an attribute value');
                if (Object.hasOwn(el.attrs, an)) fail(`the attribute ${an} twice`);
                el.attrs[an] = decodeXmlText(raw, `attribute ${an}`);
                i = end + 1;
            }
            if (stack.length === 1) { roots++; if (roots > 1) fail('a second root element'); }
            top.children.push(el);
            if (!el.selfClosed) stack.push(el);
        } else {
            const next = text.indexOf('<', i);
            const end = next < 0 ? text.length : next;
            const chunk = text.slice(i, end);
            if (stack.length === 1) { if (chunk.trim() !== '') fail('text outside the root element'); } else {
                if (chunk.includes(']]>')) fail('"]]>" in text');
                top.text += decodeXmlText(chunk, `<${top.name}>`);
            }
            i = end;
        }
    }
    if (stack.length !== 1) throw new XmlError(`<${stack[stack.length - 1].name}> is not closed`);
    if (roots !== 1) throw new XmlError('no root element');
    return doc.children[0];
}

const kids = (el, n) => el.children.filter((c) => c.name === n);

export function validateFeed(text, { maxJobs }) {
    let root;
    try {
        root = parseXml(text);
    } catch (e) {
        return { errors: [`feed.xml is not well-formed XML: ${e.message}`], links: [] };
    }
    const errors = [];
    if (root.name !== 'rss' || root.attrs.version !== '2.0') errors.push('feed.xml: the root is not <rss version="2.0">');
    const channels = kids(root, 'channel');
    if (channels.length !== 1) return { errors: [...errors, 'feed.xml: not exactly one <channel>'], links: [] };
    const ch = channels[0];
    for (const n of ['title', 'link', 'description']) if (kids(ch, n).length !== 1) errors.push(`feed.xml: the channel needs one <${n}>`);
    const chLink = kids(ch, 'link')[0]?.text.trim();
    if (chLink && !/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(chLink)) errors.push('feed.xml: the channel link is not a GitHub repository');
    const items = kids(ch, 'item');
    if (items.length > maxJobs) errors.push(`feed.xml has ${items.length} items, more than MAX_JOBS (${maxJobs})`);
    const links = [];
    items.forEach((it, i) => {
        const at = `feed.xml item ${i + 1}`;
        for (const n of ['title', 'link', 'guid']) if (kids(it, n).length !== 1) errors.push(`${at}: needs one <${n}>`);
        const title = kids(it, 'title')[0]?.text ?? '';
        const reason = titleScreenReason(title);
        if (reason) errors.push(`${at}: the title fails the title screen (${reason})`);
        const link = (kids(it, 'link')[0]?.text ?? '').trim();
        const vendor = (kids(it, 'category')[0]?.text ?? '').trim();
        const p = postingUrlProblem(link, VENDORS.includes(vendor) ? vendor : undefined);
        if (p) errors.push(`${at}: link: ${p}`);
        links.push(link);
    });
    return { errors, links };
}

// ---------- new-today.md ----------

export function validateMarkdown(text) {
    const errors = [];
    const t = text.normalize('NFKC');
    if (AT_RE.test(t)) errors.push('new-today.md holds an "@"');
    if (PROFILE_RE.test(t)) errors.push('new-today.md holds linkedin, calendly or lnkd.in');
    if (hasMarker(t)) errors.push('new-today.md holds a mask marker');
    for (const m of t.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)<>\]|]+/gi)) {
        const p = postingUrlProblem(m[0].replace(/\\$/, ''));
        if (p) errors.push(`new-today.md: link ${m[0].slice(0, 80)}: ${p}`);
    }
    const day = /^# New open roles: (\d{4}-\d{2}-\d{2})$/m.exec(t)?.[1] ?? null;
    if (!day) errors.push('new-today.md: no "# New open roles: <day>" heading');
    return { errors, day };
}

// ---------- all four ----------

export function limitsFromEnv(env = process.env) {
    const num = (v, d) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : d);
    return {
        maxJobs: num(env.MAX_JOBS, 5000),
        limits: Object.fromEntries(FILE_KEYS.map((k) => [k, num(env[`MAX_BYTES_${k.replace(/\W/g, '_').toUpperCase()}`], FILE_LIMITS[k])])),
    };
}

/** files: { key: Buffer | string }. Returns a list of problems; empty means every file may be committed. */
export function validateFiles(files, { maxJobs = 5000, limits = FILE_LIMITS } = {}) {
    const errors = [];
    const text = {};
    for (const key of FILE_KEYS) {
        const raw = files[key];
        if (raw === undefined || raw === null) { errors.push(`${key} is missing`); continue; }
        const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : Buffer.from(raw);
        if (buf.length === 0) { errors.push(`${key} is empty`); continue; }
        if (buf.length > limits[key]) { errors.push(`${key} is ${buf.length} bytes, over its limit of ${limits[key]}`); continue; }
        try {
            text[key] = new TextDecoder('utf-8', { fatal: true }).decode(buf);
        } catch {
            errors.push(`${key} is not UTF-8`);
        }
    }
    let json = null;
    if (text['latest.json'] !== undefined) {
        json = validateLatestJson(text['latest.json'], { maxJobs });
        errors.push(...json.errors);
    }
    let csv = null;
    if (text['latest.csv'] !== undefined) {
        csv = validateCsv(text['latest.csv'], { maxJobs, updated: json?.updated ?? null });
        errors.push(...csv.errors);
    }
    let feed = null;
    if (text['feed.xml'] !== undefined) {
        feed = validateFeed(text['feed.xml'], { maxJobs });
        errors.push(...feed.errors);
    }
    let md = null;
    if (text['new-today.md'] !== undefined) {
        md = validateMarkdown(text['new-today.md']);
        errors.push(...md.errors);
    }
    if (json && csv && json.errors.length === 0 && csv.errors.length === 0 && json.roles.length !== csv.rows.length) {
        errors.push(`latest.csv has ${csv.rows.length} rows but latest.json ${json.roles.length} roles`);
    }
    if (json && feed && json.errors.length === 0) {
        const urls = new Set(json.roles.map((r) => r.url));
        const strays = feed.links.filter((l) => !urls.has(l));
        if (strays.length) errors.push(`feed.xml links ${strays.length} posting(s) that are not in latest.json`);
    }
    if (json?.updated && md?.day && json.updated !== md.day) errors.push(`new-today.md is of ${md.day} but latest.json of ${json.updated}`);
    if (errors.length > MAX_ERRORS) return [...errors.slice(0, MAX_ERRORS), `... and ${errors.length - MAX_ERRORS} more problems`];
    return errors;
}

async function main(dir) {
    if (!dir) {
        console.error('Usage: node scripts/validate.mjs <folder>');
        return 2;
    }
    const files = {};
    for (const key of FILE_KEYS) {
        try {
            files[key] = await readFile(path.join(dir, key));
        } catch {
            files[key] = null;
        }
    }
    const errors = validateFiles(files, limitsFromEnv());
    if (errors.length) {
        for (const e of errors) console.error(`::error::${e.replace(/[\r\n%]/g, ' ')}`);
        console.error(`Validation failed: ${errors.length} problem(s). Nothing may be committed.`);
        return 1;
    }
    console.log(`Validation passed: ${FILE_KEYS.join(', ')}.`);
    return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = await main(process.argv[2]);
}
