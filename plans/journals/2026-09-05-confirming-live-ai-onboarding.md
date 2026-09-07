# Confirming live AI onboarding

## Outcome

Persisted `agy/claude-opus-4-6-thinking` after explicit approval of the protected
environment-file edit. Restarted the existing development server on port 3000.
Real browser registration and onboarding produced an AI draft in 76.211 seconds;
the successful Antigravity run reported 74,733 ms, no repair, and no validation
errors. The stored plan passed the domain gates and remained unapproved.

## Verification and cleanup

The browser plugin had no available connection. Used the project's installed
Playwright Chromium and virtual passkey helper against the real dev server,
without replacing network responses. A verified database backup preceded the
temporary registration fixtures. All temporary accounts, invitation, and
generated records were removed; original users were preserved. The browser
closed, and the replacement dev server remains available to the user.

The earlier service smoke, 1,454 unit/DOM tests, 484 integration tests, lint,
typecheck, and webpack production build passed. The full verification command
still has the existing handoff-formatting issue; the normal Turbopack production
build previously failed on a local worker port permission error. Browser success
does not erase those distinct limitations. No commit or push was made.

## Next

The AI-first-cycle slice has no remaining manual criterion. Parent Phase 3 still
needs rescheduling, previous-performance verification, device checks, and the
first gym session to begin the fourteen-day window for cycle reviews.
