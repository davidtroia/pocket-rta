# Pocket RTA: notes for Claude

Read this first. It records where the project stands and how the owner wants to work.

## Where we are (updated December 28, 2026)
- **Version 1.0 is in App Review**, submitted with **build 39** (main at `4ef5cba`).
- The Pro in-app purchase (`com.balancedigitalllc.pocketrta.pro`, $1.99, non-consumable) went in with it. Store check reported its state as `WAITING_FOR_REVIEW`.
- **Why we submitted without a working TestFlight purchase:** on iOS 27, TestFlight purchases fail for apps that have never passed review. Unlock Pro returns "cancelled" after a correct password. Restore makes `AppStore.sync()` throw ("Could not reach the App Store"). A Sandbox account didn't help either. This happened on builds 33, 37 and 39. The app shows Apple's result correctly, so don't change the purchase code to "fix" it.
- If App Review rejects the app, read their note first, then fix exactly what they report.

## Open items for the next revision
1. **Remove the diagnostic code before any new build.** Commit `95d4b59` (built as build 40, never submitted) adds a `[diag: …]` line under purchase errors that customers would see. Revert it or hide it before the next upload.
2. Draft PR 58 re-renders the App Store screenshots so they show the MIC button. It's waiting on the owner's OK to merge.
3. TestFlight feedback (from Store check; it may be older than the current builds):
   - RTA/SPL y-axis range should go higher (120–140).
   - The mic sometimes stops working after leaving and returning to the app.
   - The simulation runs hot.
   - The start tip pointing to the mic button doesn't always show.
4. Bluetooth/earbud mic choice; optional OVER warning on the IN meter.
5. Later projects, not part of 1.0: Apple Watch companion; iCloud sync (see ROADMAP.md).

## How the owner works
- Check with him before any merge, TestFlight build, deploy or deletion.
- Stop before Submit for Review. He submits in App Store Connect himself.
- Work on `claude/*` branches with draft PRs.
- Never ask for or handle secrets in chat. They go into GitHub settings or a secure form only.
- This repo is public, and workflow logs are too. Never print tester emails, names or phone numbers.
- He works from his phone. Give one short step at a time, listen to exactly what he says, and don't repeat a suggestion he has already ruled out.
- The `davidtroia-site` folder belongs to Site Desk. Claude doesn't deploy the site.

## Useful commands (`gh api` REST only; GraphQL is refused)
- TestFlight build:
  `gh api repos/davidtroia/pocket-rta/actions/workflows/testflight.yml/dispatches -X POST -f ref=main -f 'inputs[runner]=xcode-27'`
  - Runner options: `xcode-27`, `macos-latest`, `macos-26-intel`, `macos-15`.
  - The build number is the run number.
  - `npm test` runs first, so a failing test blocks the upload.
- Store check (App Store Connect state, builds, TestFlight feedback):
  `gh api repos/davidtroia/pocket-rta/actions/workflows/store-check.yml/dispatches -X POST -f ref=main`
- Store screenshots: start `python3 -m http.server 8765`, then run `node tools/render-store.js` (needs `npm i --no-save sharp`).
- Tests: `npm test`.
