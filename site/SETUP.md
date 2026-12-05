# Setting up the website

This takes about 30 minutes, once. You need the GitHub account that owns `football_table` and an email address for Cloudflare. Everything here is on free plans.

When you're done:

- **Public site:** `https://<project>.pages.dev`. Anyone with the link can see the table, results, chart, stats and partnerships.
- **Enter results:** `https://<project>.pages.dev/enter/`. Only emails on your list can open it, after signing in with a one-time code.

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
python site/build.py           # checks the data, compares with the notebooks, builds site/dist
node site/tests/functions.test.mjs
```

To look at the site locally, including the Enter results page with a pretend login, run `node site/tests/dev-server.mjs` and open <http://localhost:8788>. Saves there stay in memory and never touch your files or GitHub.

## Step 2. Create the Cloudflare Pages project

1. Sign up at <https://dash.cloudflare.com/sign-up> and turn on two-factor authentication (**My Profile** > **Authentication**).
2. Go to **Workers & Pages** > **Create** > **Pages** > **Connect to Git**.
3. Connect your GitHub account. When GitHub asks which repositories Cloudflare can see, choose **Only select repositories** and pick `football_table`.
4. Pick the `football_table` repo and fill in the build settings:

   | Setting | Value |
   |---|---|
   | Project name | e.g. `latchmere`. This becomes `latchmere.pages.dev` |
   | Production branch | `main` |
   | Framework preset | None |
   | Build command | `pip install -r requirements.txt && python build.py` |
   | Build output directory | `dist` |
   | Root directory (advanced) | `site` |

5. Click **Save and Deploy**. The first build takes 1 to 2 minutes. The log should end with lines like these:

   ```
   Site vs notebooks: all 6989 checks match across S1, S2, S3, S4, S5, S6
   Built 134 pages for 6 seasons into .../site/dist
   ```

6. Open `https://<project>.pages.dev`. The public site is now live. The Enter results page won't work until steps 3 to 5 are done.

## Step 3. Make the GitHub token

The save function uses this token to commit to the CSVs. Its permissions are limited to the contents of this one repository.

1. On GitHub, go to **Settings** > **Developer settings** > **Personal access tokens** > **Fine-grained tokens** > **Generate new token**.
2. Fill in the form:
   - **Token name:** `latchmere-website`
   - **Expiration:** 1 year. Put a reminder in your calendar to renew it.
   - **Repository access:** Only select repositories > `football_table`
   - **Permissions** > **Repository permissions** > **Contents:** Read and write. Leave everything else at No access. Metadata: Read-only is added automatically.
3. Click **Generate token** and copy it. GitHub shows it only once.

## Step 4. Give the token and settings to Cloudflare

In Cloudflare, go to **Workers & Pages** > your project > **Settings** > **Variables and Secrets**. Add these for **Production**:

| Name | Type | Value |
|---|---|---|
| `GITHUB_TOKEN` | **Secret** | The token from step 3 |
| `GITHUB_REPO` | Text | `Deadlocked2/football_table` |
| `GITHUB_BRANCH` | Text | `main` |
| `ACCESS_TEAM_DOMAIN` | Text | Fill in after step 5, e.g. `latchmere.cloudflareaccess.com` |
| `ACCESS_AUD` | Text | Fill in after step 5, the Application Audience (AUD) tag |
| `ALLOWED_EMAILS` | Text | Optional. A comma-separated list of emails, as a second check alongside the Access list. If you set it, keep it in step with the Access list. |

Variable changes take effect only after the next deployment. Once step 5 is done, go to **Deployments**, find the latest one and click **Retry deployment**.

## Step 5. Put the login in front of the Enter results page

1. In Cloudflare, open **Zero Trust**. The first time, it asks you to choose a team name, e.g. `latchmere`, and the **Free** plan. It may ask for a payment card even on the free plan. Your team domain is `<team>.cloudflareaccess.com`. Put it in `ACCESS_TEAM_DOMAIN`.
2. Check that **One-time PIN** is on: **Settings** > **Authentication** > **Login methods**. It is on by default.
3. Go to **Access** > **Applications** > **Add an application** > **Self-hosted**.
   - **Application name:** `Latchmere enter results`
   - **Session duration:** 1 month, so organisers don't have to sign in every week
   - **Destinations (public hostnames):** add two:
     - domain `<project>.pages.dev`, path `enter`
     - domain `<project>.pages.dev`, path `api`
4. Add a policy:
   - **Name:** `Organisers`, **Action:** Allow
   - **Include** > **Emails:** your email and each organiser's email
5. Save the application. On its **Overview** (or **Basic information**) tab, copy the **Application Audience (AUD) Tag** into `ACCESS_AUD`.
6. Protect the preview builds too. In **Workers & Pages** > your project > **Settings** > **General**, find **Access policy** and click **Enable access policy**. Previews of unmerged branches then also need a login.
7. Retry the latest deployment (step 4) so the function picks up the new variables.

## Step 6. Test it

1. Open `https://<project>.pages.dev/enter/` in a private browser window. Cloudflare should ask for your email and send you a code.
2. After signing in, the page says **Signed in as …** and loads Season 6.
3. Enter a real night, review it and save. The message links to the commit on GitHub, which records the organiser's name (the part of their email before the @).
4. After about 2 minutes, the table shows the result.
5. Check that the login is really required. In a private window, opening `https://<project>.pages.dev/api/season` should show the Cloudflare sign-in page, not data.

## Day to day

- **Adding an organiser:** Zero Trust > Access > Applications > `Latchmere enter results` > Policies > Organisers. Add their email, and add it to `ALLOWED_EMAILS` too if you use that. Then send them the `/enter/` link.
- **Removing an organiser:** delete their email from the same places. To end their current session straight away, go to **Zero Trust** > **My Team** > **Users**, find them and choose **Revoke session**.
- **Committing directly still works.** Edit a CSV and push. The site rebuilds in about 2 minutes. If someone saves the same night from the website meanwhile, their save is refused instead of overwriting yours.
- **New regular player:** use **Add new player to the list** on the Enter results page, or add a line to `data/players.csv`.
- **Same person, different names:** `data/aliases.csv` maps each old name to the name the site shows, which is always the name they used most recently as a regular (for example `Gazprom,Wilf`). If someone changes name, put the new name in `data/players.csv`, and in `data/aliases.csv` point all their old names to it. The build warns if a shown name isn't the latest one. The site combines them everywhere. The CSVs keep the names as entered. Only the shown name goes in `data/players.csv`. Ringer names (with `*`) are never combined.
- **New season:** use **Start a new season** at the bottom of the Enter results page. It creates `S7_results.csv` with 52 weeks of blank fixtures. The site switches to it once its first result is saved.
- **Double-header nights:** press **+ Add another game** on the Enter results page (up to 3 games a night). Players can be picked in more than one game. The **0–0 bonus** box, ticked by default, adds a 0–0 row for each regular who played in more than one game, as in S5.
- **A night the data checks wrongly flag:** if you've checked it by hand, add its season and date to `site/known_ok.json` and its warnings stop showing.

## When a build fails

A failed build leaves the last good site live. Look at **Workers & Pages** > your project > **Deployments** > the failed one > **View details** to see the build log. There are two kinds of failure:

- `ERROR S6 line 123: …`: a CSV row has a problem, such as a missing score or scores that don't mirror. Fix that line and push.
- `Site vs notebooks: N difference(s)`: a change to `site/league.py` or the notebooks made their numbers disagree. Make the two match again.

To get an email when a build fails, go to **Manage account** > **Notifications** > **Add**, choose the **Pages** project updates notification, pick your project and tick **Deployment failed**.

Warnings, such as a name that isn't on the players list, don't stop the publish. They're listed at the bottom of the Enter results page.

## If the token leaks

On GitHub, delete the token (**Settings** > **Developer settings** > **Fine-grained tokens**). Then make a new one (step 3), replace `GITHUB_TOKEN` in Cloudflare, and retry the deployment. A leaked token can only edit files in this repo, and every change it made shows in the git history, so any bad edit can be undone.

## How the code is laid out

```
site/
├── build.py                   builds dist/ from data/*.csv (Cloudflare runs this)
├── league.py                  scoring rules and stats, copied from Create_Stats/LatchTable
├── check_against_notebooks.py runs the notebooks' own code on every season and compares
├── checks.py                  data checks (errors stop the build, warnings are listed)
├── known_ok.json              nights checked by hand and marked OK
├── static/                    CSS/JS and the Enter results page, copied into dist/
├── functions/api/             Cloudflare Pages Functions: season, save, players, new-season
├── lib/                       shared JS: CSV editing and validation, GitHub API, Access login check
└── tests/                     functions.test.mjs (node) and dev-server.mjs (local preview)
```
