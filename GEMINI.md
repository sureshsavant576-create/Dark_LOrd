# Repository & Project Guidelines

## Git & Repository Rules
- **Target Repository**: `https://github.com/sureshsavant576-create/Dark_LOrd` (`origin`); remote `origin` must remain configured to `https://github.com/sureshsavant576-create/Dark_LOrd.git`.
- **Single Branch Only**: Work on one branch only (`main`). Do not create or switch to separate feature branches.
- **Ask before pushing**: Never commit or push unless the user explicitly asks in that conversation.

## Prototype Development Constraints
- **Avoid Login**: Do not include login pages, sign-in forms, or authentication barriers in prototypes. All features must be directly accessible immediately without requiring authentication. The seeded persona selector is a demo convenience — always label it as such; never describe it as real authentication or authorization.
- **Size Limit (< 10 MB)**: Keep the entire repository, dependencies, and asset footprint strictly under 10 MB. Avoid heavy media, unnecessary packages, or large binaries. Prefer Node.js built-ins (the app currently has zero third-party runtime dependencies).

## Truthfulness Rules (docs, README, resume claims)
- The running app uses local SQLite (`node:sqlite`, Node.js >= 22.5). Supabase files under `supabase/` are a separate, not-yet-integrated schema/catalog API — never claim the app runs on Supabase/PostgreSQL unless the code actually does.
- AI (Gemini / OpenAI-compatible) is optional and key-gated; without a key, deterministic local matching and labeled fallbacks run. Never claim live AI behavior that was not verified with a real key, and keep fallback output clearly labeled in the UI.
- Analytics include seeded simulated usage events; demo numbers must be described as illustrative.
- Test counts in docs/resume must come from an actual `npm test` run (`node --test`), not from memory.
- No real secrets in the repo: `.env.example` holds empty values/placeholders only; real keys go in a git-ignored `.env` or a secret manager.

## Verify Before Handing Over
- Run `npm run check` and `npm test` (Node >= 22.5; CI runs Node 22 and 24).
- Report failures and honest limitations plainly instead of overselling.
