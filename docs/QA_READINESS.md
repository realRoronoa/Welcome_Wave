# Follow-up implementation and deployment — 10 December 2026

The follow-up implements real squad audio using the existing Agora SDK, scoped renewable tokens, microphone publishing/subscription, mute, reconnection status, heartbeat, stale presence expiry, atomic concurrent joins, and cleanup on leave/navigation. No new direct runtime dependency was added. Firebase was upgraded to 13.5.x to remove the remaining Firebase/Firestore advisories; the runtime npm audit now reports zero vulnerabilities.

Annual leave and reimbursement entitlements now use calendar years and reset January 1 with no carryover. Leave spanning New Year is split into business days per year; receipt date determines the reimbursement year. History is retained. The UI follows the selected dates, displays the applicable year and explains the policy. Organisation-scoped transaction locks prevent concurrent claims/leave decisions from bypassing balances or overlap checks.

Follow-up verification: 27 workplace/rollover/permission checks passed; 3 PostgreSQL concurrency checks passed; 6 frontend audio lifecycle checks passed; TypeScript, lint and production build passed. A Vercel preview build completed successfully. Production deployment and live browser verification are in progress; the record below describes the earlier baseline audit and is superseded for implemented features.

---

# Welcome Wave: release readiness audit

Date: 10 December 2026. Source baseline: `2360d15`, plus the fixes in this workspace.
Deployment checked: https://welcome-wave-umber.vercel.app/

**Historical audit decision: hold production sign-off.** Automated checks and live API checks provide useful coverage, but browser access was unavailable. Visual layout, keyboard interaction, mobile behavior, real authentication and external integrations have not received an end-to-end sign-off. The workspace changes have not been deployed.

## Fixed in this audit

| Finding | Change | Verification |
| --- | --- | --- |
| Leave notice policies were stored but never enforced | Enforce calendar-day notice for annual/personal leave; mirror it in the UI and expose the setting. Sick leave retains its retroactive exception. | API regressions; TypeScript/build |
| A whitespace handover ID bypassed the mandatory buddy requirement | Normalize the ID before validation; require an active teammate in the same organisation and project. | API regressions |
| Approval/reapproval could invalidate squad coverage, balance or overlap rules; mentors were missing their squad and inactive people counted toward coverage | Recheck current approved peer absences, available balance, consecutive-day limits and overlapping requests before approval. | API regressions |
| Reapproving a rejected reimbursement could exceed the current allowance | Check the current category and total allowances when approving or marking a claim paid. | API regression |
| Invalid reimbursement policies could partially save earlier entries | Validate all requested caps before writing any of them. | API regression |
| Counting a range ending at Python's maximum date could crash the API | Compute business-day totals without advancing beyond the end date. | Boundary regression |
| Changing the start date could retain a half-day flag on a multi-day range | Clear the flag when the dates differ. | TypeScript/build; browser verification outstanding |
| Huddle controls implied a working microphone/audio connection, but the endpoint only stores presence | Label the room as presence only, remove simulated audio activity and the nonfunctional mute control. Audio conferencing remains a release gap. | Source review/build; browser verification outstanding |
| Exported calendar text was not escaped | Escape backslashes, separators and newlines; add DTSTAMP and the final CRLF. | Source review/build; calendar import verification outstanding |
| Every idle workspace downloaded the 3 MB voice SDK bundle | Import RTC only when starting a call and RTM when connecting signaling; cancel delayed startup when leaving the page. The voice screen bundle is now about 13.45 KB, before SDKs. | Production build; real audio verification outstanding |
| The dependency lock contained critical websocket-driver advisories | Update websocket-driver 0.7.5 to 0.8.3 and its existing websocket-extensions dependency. | npm audit: zero critical advisories after the update |
| PostgreSQL CI could hide pytest's exit status behind tee | Enable pipefail in that job. | Workflow/source review |
| robots.txt and sitemap.xml returned 404 | Add both public files; exclude app/login/preboarding/API paths from crawling. | Files included in final build; deployment outstanding |
| Two database assertions no longer matched supported behavior | Supply the showcase setting in the auth test's mock; include and actually create the recording transcript sidecar in the organisation deletion test. | PostgreSQL verification below |

## Verification record

| Check | Result |
| --- | --- |
| Live deployment smoke | **64/64 passed**: public routes/config/health, signed-out access rejection, and five demo roles across Home, project data, voice configuration/history, reports, wallet, leave and squad chat. Expected role denials are checked explicitly. |
| Public routing and entry assets | 14 document routes and 9 referenced entry assets returned HTTP 200. This verifies delivery, not rendered page behavior. |
| New regression tests + existing workplace journeys | **12 passed**. Reimbursement upload/inspection/decisions, leave rules/decisions/cancellation, team isolation/DMs, bill analysis, polls, edits, bookmarks, huddles and digest behavior. |
| Full backend baseline suite | **1,361 passed, 101 skipped, 2 warnings** in 17m53s on Python 3.11.14. This run began before edits; the final workplace changes are separately covered by the 12 passing tests above. Database checks were run separately as described below. Remaining environment-dependent skips are not claimed as passed. CI/images target Python 3.12; that interpreter was not used locally. |
| PostgreSQL integration suite | **79 passed** in the final database-enabled run (including mixed privacy/reliability tests), plus **23 passed** in the earlier board, chat-writer, handover, legal and lifecycle modules, **34 passed** in the dual-store/erasure run and **4 passed** in the PostgreSQL audit-log run: **140 passing checks across these database-enabled runs**, including repeated in-memory reliability/store checks. The initially failing auth/deletion assertions passed after correcting their fixtures. The concurrency timing test passed both in isolation and in the final run. Used an isolated PostgreSQL 16 + pgvector container; no existing application database was used. |
| Frontend | TypeScript check and production build passed. Built HTML has no inline scripts/event handlers; bundles passed the CI eval/new Function check. |
| Retrieval evaluation | All configured gates passed. Golden recall@5 1.00; demo recall@5 0.94; self-hosted recall@5 0.77. Real-model answer quality was skipped because the test environment has no real model configured. |
| Python lint / installed dependency consistency | Ruff and pip check passed. |
| Python advisory scan | OSV query of all 91 exact requirements.lock package versions returned no known advisories. This is an advisory lookup, not a substitute for deployment/image scanning. |
| npm runtime advisory scan | Critical count fell from 1 to 0. Four high entries remain in the Firebase/Firestore dependency chain, all tracing to the existing reviewed @grpc/grpc-js advisory. CI already documents its exclusion: this app imports Firebase Auth/App and does not ship the Node Firestore/grpc server code. |
| Brand contrast | Every configured light/dark/panel/rail pair passed the repository's WCAG AA contrast checker. This does not certify accessibility of all rendered controls. |
| Infrastructure rendering | Docker Compose config validated; staging and production rendered 48 Kubernetes objects each, self-hosted 20; no embedded Secret resources. No infrastructure was deployed. |

## Open release checks

1. Set the real legal operator name/address, legal and privacy contact emails, governing law and courts. All six are currently unset in the live public configuration. Supply the real hosting/processing location details where required. Review and then configure consent enforcement; the live API currently reports `legal.enforced=false`. These values must come from the operator.
2. Enable a browser testing connection and complete desktop/mobile layout, keyboard navigation, focus management, modal behavior, screen-reader names, loading/error/retry states and route navigation checks. Neither the Paradev browser CLI nor the browser access host was available in this session. No click-through or screenshot certification is claimed.
3. Verify real Firebase email/password and Google sign-in, email verification/reset, invitations, and session expiry using a dedicated test account.
4. Exercise a real Agora/Murf microphone conversation, reconnect, transcript persistence, call stop/navigation cleanup, and resulting approvals. Configuration/history endpoints passing does not establish working audio.
5. Verify SMTP delivery, Google Calendar OAuth/Meet creation, Drive recording import/upload/consent, and repository connection/indexing/webhooks with dedicated integration fixtures. No email was sent and no external calendar or repository was changed during this audit.
6. Squad huddles currently provide presence and raised hands, with no media transport. Implement and test real conferencing before advertising them as audio calls.
7. Verify backup restoration, representative load and concurrent workplace decisions on the actual deployment. Confirm the intended annual allowance reset/rollover policy; current balance functions sum stored requests/claims without a year parameter.
8. Deploy the reviewed fixes, run the smoke check again, and verify the added crawler files and browser flows against that exact deployment.

## Repeatable checks

Run from the repository root:

```sh
backend/.venv/bin/python scripts/qa_smoke.py --base-url https://welcome-wave-umber.vercel.app --demo-accounts --output /tmp/welcome-wave-live-smoke.json
```

The smoke command signs in only to publicly advertised demo accounts. It records status/role checks without saving session tokens, and does not submit messages, requests, approvals or account creation.

Local validation commands:

```sh
cd backend
.venv/bin/python -m pytest -q
.venv/bin/python -m pytest -q tests/test_workplace_readiness.py tests/test_workplace.py
.venv/bin/python -m ruff check . ../scripts/qa_smoke.py
MODE=demo .venv/bin/python -m eval.run_eval
```

```sh
cd frontend
./node_modules/.bin/tsc --noEmit -p .
./node_modules/.bin/vite build --outDir /tmp/welcome-wave-qa-build
npm audit --omit=dev
```

Postgres tests require a **disposable** server through TEST_PG_ADMIN_URL. Their fixtures create/drop databases and cluster roles. Never point them at an existing application database.

## Final state

All started validation commands have finished. The temporary PostgreSQL test container was removed. No commits, pushes, deployments, production data deletion, emails or calendar changes were made. Review the workspace diff and resolve the open release checks before shipping.
