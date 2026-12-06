# Setting up the website

This takes about 30 minutes, once. You need the GitHub account that owns `football_table` and an email address for Cloudflare. Everything here is on free plans.

When you're done:

- **Public site:** <https://tnf-latch.pages.dev>. Anyone with the link can see the table, results, chart, stats and partnerships.
- **Enter results:** <https://tnf-latch.pages.dev/enter/>. Only emails on your list can open it, after signing in with a one-time code.

The pieces fit together like this:

| Piece | Where it lives | What it does |
|---|---|---|
| Season CSVs and code | GitHub, `football_table` repo | Holds the data and its history, as now |
| Website | Cloudflare Pages | Rebuilds the site whenever the repo changes |
| Save function | Cloudflare Pages Functions (`site/functions/`) | Writes a night's results to the CSV through the GitHub API |
| Login | Cloudflare Zero Trust Access | Lets only approved emails reach `/enter/` and `/api/` |

---

## Step 1. Push the code

Commit the new `site/` folder and `data/players.csv`, then push to `main`.

Before pushing, you can run the same checks Cloudflare will run:

```
pip install -r site/requirements.txt
python site/build.py           # checks the data, compares with the notebooks, runs the
                               # Enter results tests (if Node is installed), builds site/dist
```

To look at the site locally, including the Enter results page with a pretend login, run `node site/tests/dev-server.mjs` and open <http://localhost:8788>. Saves there stay in memory and never touch your files or GitHub.

## Step 2. Create the Cloudflare Pages project

1. Sign up at <https://dash.cloudflare.com/sign-up> and turn on two-factor authentication (**My Profile** > **Authentication**).
2. Go to **Workers & Pages** > **Create** > **Pages** > **Connect to Git**.
3. Connect your GitHub account. When GitHub asks which repositories Cloudflare can see, choose **Only select repositories** and pick `football_table`.
4. Pick the `football_table` repo and fill in the build settings:

   | Setting | Value |
   |---|---|
   | Project name | `tnf-latch`. This becomes `tnf-latch.pages.dev` |
   | Production branch | `main` |
   | Framework preset | None |
   | Build command | `pip install -r requirements.txt && python build.py` |
   | Build output directory | `dist` |
   | Root directory (advanced) | `site` |

5. Click **Save and Deploy**. The first build takes 1 to 2 minutes. The log should end with lines like these:

   ```
   Site vs notebooks: all 7919 checks match across S1, S2, S3, S4, S5, S6
   24 tests passed
   Built 135 pages for 6 seasons into .../site/dist
   ```

6. Open <https://tnf-latch.pages.dev>. The public site is now live. The Enter results page won't work until steps 3 to 5 are done.

## Step 3. Make the GitHub token

The save function uses this token to commit to the CSVs. GitHub can only limit a token to one repository, not to some of its files, so the token could change anything in `football_table`, including the website's own code. The website itself only ever writes `data/S*_results.csv`, `data/players.csv` and `data/aliases.csv` (anything else is refused in `site/lib/github.js`), but that doesn't help if the token leaks. That's why it's kept as a Cloudflare secret, expires after a year, and why step 3b protects `main`.

1. On GitHub, go to **Settings** > **Developer settings** > **Personal access tokens** > **Fine-grained tokens** > **Generate new token**.
2. Fill in the form:
   - **Token name:** `tnf-website`
   - **Expiration:** 1 year. Put a reminder in your calendar to renew it.
   - **Repository access:** Only select repositories > `football_table`
   - **Permissions** > **Repository permissions** > **Contents:** Read and write. Leave everything else at No access. Metadata: Read-only is added automatically.
3. Click **Generate token** and copy it. GitHub shows it only once.

## Step 3b. Protect the main branch

This stops anyone with the token (or anyone else) from rewriting or deleting the history, so every change stays visible and can be undone.

1. On GitHub, open `football_table` > **Settings** > **Rules** > **Rulesets** > **New ruleset** > **New branch ruleset**.
2. **Ruleset name:** `Protect main`. **Enforcement status:** Active.
3. **Target branches** > **Add target** > **Include default branch**.
4. Under **Branch rules**, tick **Restrict deletions** and **Block force pushes**. Leave the rest unticked: requiring pull requests or reviews would stop the website saving results.
5. Click **Create**.

Check the commit list now and then for anything unexpected. Website saves all start with `Add S…`, `Update S…`, `Add player` or `Start S…`, and only touch `data/`.

## Step 4. Give the token and settings to Cloudflare

In Cloudflare, go to **Workers & Pages** > your project > **Settings** > **Variables and Secrets**. Add these for **Production**:

| Name | Type | Value |
|---|---|---|
| `GITHUB_TOKEN` | **Secret** | The token from step 3 |
| `GITHUB_REPO` | Text | `Deadlocked2/football_table` |
| `GITHUB_BRANCH` | Text | `main` |
| `ACCESS_TEAM_DOMAIN` | Text | Fill in after step 5, e.g. `tnf.cloudflareaccess.com` |
| `ACCESS_AUD` | Text | Fill in after step 5, the Application Audience (AUD) tag |
| `ORGANISER_NAMES` | **Secret** | Optional. Nicknames to put in commit messages, e.g. `you@example.com=Ed, them@example.com=Sam`. Without it, commits just say "Entered on the website". The repo is public, so emails never go in commits. |
| `ALLOWED_EMAILS` | Text | Optional. A comma-separated list of emails, as a second check alongside the Access list. If you set it, keep it in step with the Access list. |

Variable changes take effect only after the next deployment. Once step 5 is done, go to **Deployments**, find the latest one and click **Retry deployment**.

## Step 5. Put the login in front of the Enter results page

1. In Cloudflare, open **Zero Trust**. The first time, it asks you to choose a team name, e.g. `tnf`, and the **Free** plan. It may ask for a payment card even on the free plan. Your team domain is `<team>.cloudflareaccess.com`. Put it in `ACCESS_TEAM_DOMAIN`.
2. Check that **One-time PIN** is on: **Settings** > **Authentication** > **Login methods**. It is on by default.
3. Go to **Access** > **Applications** > **Add an application** > **Self-hosted**.
   - **Application name:** `TNF enter results`
   - **Session duration:** 1 month, so organisers don't have to sign in every week
   - **Destinations (public hostnames):** add two:
     - domain `tnf-latch.pages.dev`, path `enter`
     - domain `tnf-latch.pages.dev`, path `api`
4. Add a policy:
   - **Name:** `Organisers`, **Action:** Allow
   - **Include** > **Emails:** your email and each organiser's email
5. Save the application. On its **Overview** (or **Basic information**) tab, copy the **Application Audience (AUD) Tag** into `ACCESS_AUD`.
6. Protect the preview builds too. In **Workers & Pages** > your project > **Settings** > **General**, find **Access policy** and click **Enable access policy**. Previews of unmerged branches then also need a login.
7. Retry the latest deployment (step 4) so the function picks up the new variables.

## Step 6. Test it

1. Open <https://tnf-latch.pages.dev/enter/> in a private browser window. Cloudflare should ask for your email and send you a code.
2. After signing in, the page says **Signed in as …** and loads Season 6.
3. Enter a real night, review it and save. The message links to the commit on GitHub. The commit says "Entered on the website", plus the organiser's nickname if you set `ORGANISER_NAMES`. Cloudflare's Access logs (**Zero Trust** > **Logs** > **Access**) record which email signed in.
4. After about 2 minutes, the table shows the result.
5. Check that the login is really required. In a private window, opening <https://tnf-latch.pages.dev/api/season> should show the Cloudflare sign-in page, not data.

## Day to day

- **Adding an organiser:** Zero Trust > Access > Applications > `TNF enter results` > Policies > Organisers. Add their email, and add it to `ALLOWED_EMAILS` and `ORGANISER_NAMES` too if you use them. Then send them the `/enter/` link.
- **Removing an organiser:** delete their email from the same places. To end their current session straight away, go to **Zero Trust** > **My Team** > **Users**, find them and choose **Revoke session**.
- **Committing directly still works.** Edit a CSV and push. The site rebuilds in about 2 minutes. If someone saves the same night from the website meanwhile, their save is refused instead of overwriting yours.
- **New regular player:** use **Add new player to the list** on the Enter results page, or add a line to `data/players.csv`.
- **Same person, different names:** `data/aliases.csv` maps each old name to the name the site shows, which is always the name they used most recently as a regular (for example `Gazprom,Wilf`). If someone changes name, put the new name in `data/players.csv`, and in `data/aliases.csv` point all their old names to it. The build warns if a shown name isn't the latest one. The site combines them everywhere. The CSVs keep the names as entered. Only the shown name goes in `data/players.csv`. Ringer names (with `*`) are never combined.
- **New season:** use **Start a new season** at the bottom of the Enter results page. It creates `S7_results.csv` with 52 weeks of blank fixtures, starting on the date you pick, which must be after the last saved result. The site switches to it once its first result is saved. You can start it early: until its first date, the Enter results page stays on the old season, and a save can't put a night in the wrong season.
- **Double-header nights:** press **+ Add another game** on the Enter results page (up to 3 games a night). Players can be picked in more than one game. If two games end with the same colours and score (say Whites 10–8 twice), the site keeps them apart by the order of the rows, so in a hand-edited CSV keep each game's two teams together, one game after the other. The **0–0 bonus** box, ticked by default, adds a 0–0 row for each regular who played in more than one game, as in S5.
- **A night the data checks wrongly flag:** if you've checked it by hand, add its season and date to `site/known_ok.json` (for example `[{"season": "S6", "date": "03/12/2026"}]`) and its warnings stop showing. Errors are always reported.

## When a build fails

A failed build leaves the last good site live. Look at **Workers & Pages** > your project > **Deployments** > the failed one > **View details** to see the build log. The build checks things in this order and stops at the first kind of failure:

- `ERROR S6 line 123: …`: a CSV row has a problem, such as a missing score, a date not written dd/mm/yyyy, or scores that don't mirror. Fix that line and push.
- `Site vs notebooks: N difference(s)`: a change to `site/league.py` or the notebooks made their numbers disagree. Make the two match again.
- `The Enter results tests failed`: a change to `site/functions/` or `site/lib/` broke saving. The log shows which test failed.

To get an email when a build fails, go to **Manage account** > **Notifications** > **Add**, choose the **Pages** project updates notification, pick your project and tick **Deployment failed**.

Warnings, such as a name that isn't on the players list, don't stop the publish. They're listed at the bottom of the Enter results page.

## If the token leaks

On GitHub, delete the token straight away (**Settings** > **Developer settings** > **Fine-grained tokens**). Then make a new one (step 3), replace `GITHUB_TOKEN` in Cloudflare, and retry the deployment.

A leaked token can change any file in this repo, not just the CSVs. That includes the website's code, so someone could make the site serve their own pages or change what the save function does. With step 3b's ruleset they can't rewrite or delete the history, so every change they made shows in the commit list. Check the commits made since the leak (website saves only touch `data/`), revert anything you didn't make, and push. Cloudflare then rebuilds the site from the fixed code.

## Moving to a new project name

A Cloudflare Pages project can't be renamed, so a new address (for example from `football-table.pages.dev` to `tnf-latch.pages.dev`) means a new project:

1. Create the new project as in step 2, with the same build settings and the new project name.
2. Copy the variables from the old project's **Settings** > **Variables and Secrets** to the new one, for **Production**. Secret values can't be read back, so paste the GitHub token again (or make a new one, step 3, and delete the old one), and the `ORGANISER_NAMES` value if you use it. `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` stay the same.
3. In **Zero Trust** > **Access** > **Applications** > `TNF enter results` > **Edit**, change the domain of both destinations (`enter` and `api`) to the new address. The AUD tag doesn't change.
4. Turn on the preview access policy for the new project (step 5, point 6) and the failed-build email (below), then retry the new project's latest deployment.
5. Test as in step 6, including the private-window check on `/api/season`.
6. Delete the old project: **Workers & Pages** > the old project > **Settings** > **Delete project**. Until then it still holds the GitHub token, though its Enter results page refuses everyone once Access no longer covers its address.

## How the code is laid out

```
site/
├── build.py                   builds dist/ from data/*.csv (Cloudflare runs this)
├── league.py                  scoring rules and stats, copied from Create_Stats/LatchTable
├── check_against_notebooks.py runs the notebooks' own code on every season and compares
├── checks.py                  data checks (errors stop the build, warnings are listed)
├── known_ok.json              nights checked by hand: their warnings are hidden
├── static/                    CSS/JS and the Enter results page, copied into dist/
├── functions/api/             Cloudflare Pages Functions: season, save, players, new-season
├── lib/                       shared JS: CSV editing and validation, GitHub API, Access login check
└── tests/                     functions.test.mjs (node) and dev-server.mjs (local preview)
```
