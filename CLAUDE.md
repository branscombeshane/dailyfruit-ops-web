# dailyfruit-ops-web: rules (PUBLIC repo)

The screens of the Daily Fruit ops app, served by GitHub Pages from `main` (root) at
https://trays.dailyfruit.co.za (the `CNAME` file; DNS: CNAME `trays` -> `branscombeshane.github.io`). The database and
server code live in the PRIVATE repo `branscombeshane/dailyfruit-ops` (read its CLAUDE.md).

- This repo is public: no secrets, no customer data, no server code, nothing from the private repo.
  `config.js` holds only the project URL and the PUBLISHABLE key (public by design).
- Plain HTML/JS, no build step: `index.html` (styles), `app.js` (everything), `config.js`,
  `vendor/supabase-js-<version>.js` (pinned copy; replace the file and the script tag together).
- Pushing to `main` puts it live. Bump `APP_VERSION` in `app.js` AND `version.json` (same value) with every change: open pages check
  version.json and offer "A new version of the app is available - Reload".
- If a screen needs a new table, column, view or function, deploy the migration in the private repo
  first and check its Action succeeded, then push the screen.
- Build every DOM node with `h()` (text is escaped); never put data into innerHTML.
