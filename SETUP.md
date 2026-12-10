# Putting Markety online

About 20 minutes, all in your web browser. No Terminal.

## 1. Upload the files

1. Double-click **Markety.zip** to unzip it. You'll get a folder called **markety**.
2. On GitHub, open your **markety** repository.
3. Click **Add file → Upload files**.
4. Open the markety folder on your Mac, select everything inside it (Cmd + A), and drag it all onto the GitHub page.
5. Scroll down and click **Commit changes**.

Your Mac hides one folder (`.github`), so it won't upload. That's expected: step 2 adds it.

## 2. Add the daily robot

1. In your repository, open the **setup** folder, then **update-workflow.yml**.
2. Click the **Copy raw file** button (two overlapping squares, top right of the file).
3. Go back to the repository's main page and click **Add file → Create new file**.
4. In the name box, type exactly: `.github/workflows/update.yml`
   (GitHub turns each `/` into a folder as you type, which is fine.)
5. Click in the big box and paste (Cmd + V).
6. Click **Commit changes**, then **Commit changes** again.

## 3. Switch the website on

1. Click **Settings** (top of the repository), then **Pages** in the left menu.
2. Under **Build and deployment → Source**, choose **Deploy from a branch**.
3. Under **Branch**, choose **main** and **/ (root)**, then click **Save**.
4. Wait about two minutes and refresh. Your address appears at the top:
   `https://YOUR-USERNAME.github.io/markety/`

At first it shows sample jobs with a blue "Preview" banner.

## 4. Run the robot for the first time

1. Click the **Actions** tab. If GitHub asks, click **I understand my workflows, go ahead and enable them**.
2. Click **Update jobs** on the left, then **Run workflow → Run workflow**.
3. Wait 2–5 minutes until it shows a green tick.
4. Refresh your website. The sample jobs are replaced by real ones.

From now on it runs by itself every morning.

## If something goes wrong

- **Red cross in Actions:** click it, copy what it says, and send it to Claude.
- **Robot runs but can't save:** Settings → Actions → General → Workflow permissions → choose **Read and write permissions** → Save, then run it again.
- **Few or no jobs:** open `data/run-log.json` and send it to Claude. It shows which companies worked, which careers pages weren't found, and why jobs were skipped.

## Everyday edits (optional)

All done on GitHub: open the file, click the pencil, change it, **Commit changes**.

- **Rules change:** `data/rules.json`
- **Add companies:** `data/companies.json`
- **Resources page:** `data/resources.json`
- **Newsletter:** paste your Substack address into `data/config.json`. The Newsletter button, the About page link and the sign-up box all switch from "Launching soon" to your sign-up form.
