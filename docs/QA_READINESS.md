# Welcome Wave release readiness

Updated 10 December 2026. Production: <https://welcome-wave-umber.vercel.app/>.

## Shipped

- Squad huddles now issue scoped, renewable Agora tokens and use microphone publish, remote audio subscribe, mute, presence heartbeat, stale-member expiry and cleanup on leave/navigation. The RTC SDK loads only when needed.
- Annual leave and reimbursement budgets reset by calendar year with no carryover. New Year leave is counted per year; reimbursement year follows the receipt date. UI labels the selected year and policy. Database locks protect concurrent balance and overlap decisions.
- Earlier audit fixes cover leave notice and buddy rules, approval rechecks, current reimbursement caps, atomic policy validation, date-range edge cases, calendar escaping, runtime dependency advisories, and crawler routes.

## Release evidence

- Frontend deployed and promoted to `https://welcome-wave-umber.vercel.app/`; API deployed on Render at `https://welcome-wave-api.onrender.com/`.
- GitHub Actions run `48497508898` passed all six jobs: PostgreSQL backend (1,480 passed, 1 skipped), memory backend (1,377 passed, 104 skipped), evaluation gates, frontend tests/typecheck/build, dependency audit and container/infrastructure release checks.
- Post-deployment smoke: 64/64 checks passed across public health/config, access controls and five demo roles. Public routing/assets and robots/sitemap returned HTTP 200.
- New focused coverage: 9 rollover/huddle policy tests, 3 PostgreSQL concurrency tests and 6 frontend audio lifecycle tests passed. Runtime npm audit reported zero vulnerabilities.
- A real deployed API integration check accepted Gemini, Firebase and GitHub credentials and issued a scoped huddle token. No tokens or secrets are recorded here.

## Remaining production requirements

- The current Render free service cannot connect to Gmail SMTP on port 587. Email delivery needs an HTTPS mail provider implementation/configuration or a paid hosting plan; no upgrade or email was initiated.
- LangSmith's live trace check failed with a connection/protocol error. Investigate the configured endpoint/key and retest without exposing credentials.
- Google Calendar OAuth is configured, but no organization account is connected. Calendly signing key is absent. These integrations are not verified end to end.
- Legal operator/contact/jurisdiction fields remain unset and legal enforcement is disabled. The operator must supply accurate values and review the terms.
- The live microphone test is still pending explicit microphone permission. Agora token issuance and frontend lifecycle are tested, but a real audio call, reconnect and remote participant audio have not been certified in-browser.
- Visual desktop/mobile, keyboard and screen-reader click-through could not be completed because the browser automation host was unavailable and the Chrome window kept switching. Do not treat API smoke as rendered UI certification.
- Production backup restore, load testing, and real external calendar, mail, repository webhook and recording workflows remain unverified.

## Repeatable checks

```sh
backend/.venv/bin/python scripts/qa_smoke.py --base-url https://welcome-wave-umber.vercel.app --demo-accounts
cd frontend && npm test && npm run build && npm audit --omit=dev
```

Use only a disposable PostgreSQL server for tests whose fixtures create/drop databases or roles. No production database was used for the concurrency checks.
