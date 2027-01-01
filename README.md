# ats-open-roles

The open job postings of more than 30 technology companies (software, developer tools, AI, fintech and health tech) that hire through **Greenhouse** or **Ashby**, as a CSV file, a JSON file and an RSS feed. The files are updated once a day from the companies' public job boards. Each row links to the original posting.

Made by Aemon with [ATS Jobs Scraper](https://apify.com/aemon/ats-jobs-scraper), a paid, pay-per-use Apify Actor that we publish. The files here are free; running the Actor yourself is paid.

## Use it

**CSV** (one row per posting):

```bash
curl -sL https://raw.githubusercontent.com/aemon-cz/ats-open-roles/main/data/latest.csv -o latest.csv
```

```python
import pandas as pd
roles = pd.read_csv("https://raw.githubusercontent.com/aemon-cz/ats-open-roles/main/data/latest.csv")
print(roles[roles.remote == True][["company", "title", "location", "url"]])
```

**JSON** (the same rows):

```bash
curl -s https://raw.githubusercontent.com/aemon-cz/ats-open-roles/main/data/latest.json \
  | jq -r '.roles[] | select(.remote == true) | [.company, .title, .url] | @tsv'
```

**RSS** (only the postings that are new that day): add this address to your feed reader.

```text
https://raw.githubusercontent.com/aemon-cz/ats-open-roles/main/feed.xml
```

[new-today.md](new-today.md) shows the day's new postings, newest first, and how many open postings each company has.

## Files

| File | What it holds |
|---|---|
| [`data/latest.csv`](data/latest.csv) | Every posting seen in the last 30 days, one row each |
| [`data/latest.json`](data/latest.json) | The same rows: `{"updated": "YYYY-MM-DD", "roles": [ ... ]}`, one role per line |
| [`new-today.md`](new-today.md) | The postings first seen today, and counts per company |
| [`feed.xml`](feed.xml) | RSS 2.0: the postings first seen today |
| [`boards.json`](boards.json) | The boards we read: company, careers page, vendor, board name, day of the check |

A posting that is no longer on its board keeps its last `lastSeen` day and leaves the files 30 days after it. Git history keeps every earlier day.

## Fields

| Field | What it is |
|---|---|
| `company` | The company's name, as we checked it on its own careers page |
| `vendor` | `greenhouse`, `lever` or `ashby` |
| `board` | The company's board name on that system (it is part of the posting's link) |
| `jobId` | The vendor's public id of the posting |
| `title` | The posting's title |
| `department`, `team` | As the board gives them. Greenhouse gives no team, and its department is empty here |
| `location` | The place as the board publishes it, several places joined with `; ` |
| `remote` | `true` for a fully remote posting, `false` for hybrid or on-site, empty when the board does not say |
| `workplaceType` | `remote`, `hybrid` or `onsite`, when the board says so (Greenhouse does not) |
| `employmentType` | For example `Full-time`, when the board gives it |
| `postedAt` | The board's own posting date (ISO time, UTC) |
| `url` | The original posting |
| `firstSeen`, `lastSeen` | The first and the last day our daily run saw the posting |
| `salaryMin`, `salaryMax`, `salaryCurrency`, `salaryPeriod` | Pay, only where the board publishes it as numbers together with its period (year, month, week, day or hour); empty otherwise. Greenhouse gives no period, so its rows have no pay |

`firstSeen` and `lastSeen` are the days our daily run saw the posting, not the employer's dates. Postings change. The linked original is the source of truth.

There are no job descriptions and no names of people in these files. A posting whose title holds an e-mail address, a web link, a long number or a profile link is left out. In the CSV, a value that starts with `=`, `+`, `-` or `@` gets a leading `'`, so that a spreadsheet does not run it as a formula.

## How it is made

Once a day our own Apify account runs ATS Jobs Scraper on the boards in `boards.json`. It reads the vendors' public job-board APIs, a few requests at a time. A small program of ours turns the result into the four files and puts them in an Apify storage that anyone can read. Then a GitHub Actions workflow in this repository fetches them, checks them (they must parse, have exactly the columns above, link only to the vendors' posting pages, and stay under a size limit), and only then commits them. The workflow has no secret and may write only this repository's files.

A board is on the list only when the company's own careers page links to it.

## Your own list

- Your own companies on a schedule, with every field and the descriptions: [ATS Jobs Scraper](https://apify.com/aemon/ats-jobs-scraper) on Apify (paid, pay-per-use).
- New-jobs alerts in your own GitHub repository: the free template [aemon-cz/ats-jobs-alert](https://github.com/aemon-cz/ats-jobs-alert).

## Licence

**Licence.** The code in this repository is MIT-licensed. The files in `data/`, `new-today.md` and `feed.xml` are our own selection and arrangement of public job postings, plus the dates on which our daily run saw them. To the extent we hold any rights in them, we dedicate them to the public domain under CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/). The job postings themselves belong to the employers who published them: we hold no rights in them and grant none. Each row links to the original posting, which is the source of truth.

The code licence is in [LICENSE](LICENSE), the data note in [data/LICENSE.md](data/LICENSE.md).

## Not affiliated

This repository is not affiliated with, endorsed by or sponsored by Greenhouse, Lever, Ashby or any employer listed in it. Company names are used only to say whose public job board a row comes from. Names and trademarks belong to their owners.

## Removal

**Removal.** Are you an employer listed here and want your board left out? Open an issue or write to info@aemon.cz. Within 7 days we take your board out of the current files and stop reading it. Earlier files stay in the repository's history; if you need those removed too, say so in your request.
