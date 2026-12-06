# Setting up the website

This takes about 20 minutes, once. You need the GitHub account that owns `football_table` and an email address for Cloudflare. Everything here is on free plans, with no payment card.

When you're done:

- **Public site:** <https://tnf-latch.pages.dev>. Anyone with the link can see the table, results, chart, stats and partnerships.
- **Enter results:** <https://tnf-latch.pages.dev/enter/>. Only someone with the organiser password can save results.

The pieces fit together like this:

| Piece | Where it lives | What it does |
|---|---|---|
| Season CSVs and code | GitHub, `football_table` repo | Holds the data and its history, as now |
| Website | Cloudflare Pages | Rebuilds the site whenever the repo changes |
| Save function | Cloudflare Pages Functions (`site/functions/`) | Writes a night's results to the CSV through the GitHub API |
| Login | Built into the site (`site/lib/auth.js`) | One organiser password. The browser then stays signed in for 30 days |

---

## Step 1. Push the code

Commit the new `site/` folder and `data/players.csv`, then push to `main`.

Before pushing, you can run the same checks Cloudflare will run:

```
pip install -r site/requirements.txt
python site/build.py           # checks the data, compares with the notebooks, runs the
                               # Enter results tests (if Node is installed), builds site/dist
```

To look at the site locally, including the Enter results page with the password `tnf`, run `node site/tests/dev-server.mjs` and open <http://localhost:8788>. Saves there stay in memory and never touch your files or GitHub.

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

6. Open <https://tnf-latch.pages.dev>. The public site is now live. The Enter results page won't work until steps 3 and 4 are done.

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

## Step 4. Give the token and the login secrets to Cloudflare

In Cloudflare, go to **Workers & Pages** > your project > **Settings** > **Variables and Secrets**. Add these for **Production** only:

| Name | Type | Value |
|---|---|---|
| `GITHUB_TOKEN` | **Secret** | The token from step 3 |
| `GITHUB_REPO` | Text | `Deadlocked2/football_table` |
| `GITHUB_BRANCH` | Text | `main` |
| `ORGANISER_PASSWORD` | **Secret** | The password for the Enter results page. Make it long, for example four random words. Only give it to the person who enters results. |
| `SESSION_SECRET` | **Secret** | A random string of at least 32 characters, used to sign the login cookie. Nobody needs to know it. Make one with `python -c "import secrets; print(secrets.token_urlsafe(32))"` and paste the output. |

Variable changes take effect only after the next deployment. Go to **Deployments**, find the latest one and click **Retry deployment**.

Keep these on **Production** only. Preview builds (from other branches) then have no secrets, so their Enter results page refuses every request.

How the login works: after the right password, the site sets a cookie that keeps that browser signed in for 30 days. The cookie is signed, can't be read by scripts on the page, and is only sent over HTTPS to this site. After 5 wrong passwords in a row, that connection has to wait 15 minutes, and every wrong password takes a second to answer, so the password can't be guessed quickly.

## Step 5. Test it

1. Open <https://tnf-latch.pages.dev/enter/> in a private browser window. It asks for the organiser password.
2. Type a wrong password: it says **That password isn't right**. Then type the right one. The page says **Signed in** and loads Season 6.
3. Enter a real night, review it and save. The message links to the commit on GitHub, which says "Entered on the website". The repo is public, so commits never say who saved.
4. After about 2 minutes, the table shows the result.
5. Check that the login is really required. In a private window, opening <https://tnf-latch.pages.dev/api/season> should show `{"error":"Please sign in.",...}`, not data.

## Day to day

- **Signing out:** the **Sign out** button on the Enter results page. Use it on a shared computer.
- **Changing who can enter results:** change `ORGANISER_PASSWORD` in Cloudflare and retry the latest deployment. That signs out every browser, and only someone with the new password can sign in again.
- **Signing everyone out without changing the password:** put a new value in `SESSION_SECRET` and retry the latest deployment.
- **Only the current season can be changed from the website.** That's the newest season that has started. Earlier seasons are locked, and the save function refuses them. To fix an old result, edit that season's CSV and push.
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
2. Add the variables from step 4 to the new project, for **Production**. Secret values can't be read back from the old project, so paste the GitHub token again (or make a new one, step 3, and delete the old one). You can reuse the password, and make a fresh `SESSION_SECRET`.
3. Turn on the failed-build email for the new project (below), then retry its latest deployment.
4. Test as in step 5, including the private-window check on `/api/season`.
5. Delete the old project: **Workers & Pages** > the old project > **Settings** > **Delete project**. Until then it still holds the GitHub token and a working Enter results page.

## How the code is laid out

```
site/
├── build.py                   builds dist/ from data/*.csv (Cloudflare runs this)
├── league.py                  scoring rules and stats, copied from Create_Stats/LatchTable
├── check_against_notebooks.py runs the notebooks' own code on every season and compares
├── checks.py                  data checks (errors stop the build, warnings are listed)
├── known_ok.json              nights checked by hand: their warnings are hidden
├── static/                    CSS/JS and the Enter results page, copied into dist/
├── functions/api/             Cloudflare Pages Functions: login, logout, season, save, players, new-season
├── lib/                       shared JS: CSV editing and validation, GitHub API, password login
└── tests/                     functions.test.mjs (node) and dev-server.mjs (local preview)
```
