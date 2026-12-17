# Pocket RTA roadmap

## Before the next App Store submission
- **Remove the TestFlight Free / Pro preview** (build 28). It shows only when the app's receipt is a sandbox receipt, and App Review also installs from the sandbox, so a reviewer would see it and could unlock Pro without buying. Remove the `testerRow` / `testerNote` markup in `index.html`, the `TESTER` / `preview()` code in `js/app.js`, `isTestFlight` in `js/native-bridge.js` and `ios/App/App/ProPlugin.swift`, and `test/tester.test.js`.

## iCloud sync (on hold)

Planned, on hold until the app has saved measurements or target curves worth syncing.

### What syncs (through the person's Apple ID, no sign-in)
- Saved measurements and target curves (once they exist).
- Display and signal generator settings.
- Calibration **per device**: kept as a backup keyed to the device model, restored after a reinstall or on a new phone of the same model, and flagged "re-check with your reference". Never shared between iPhone and iPad, because their microphones differ.

### Build work that comes first
The TestFlight workflow archives unsigned and signs at export. That drops entitlements without an error, so an iCloud key-value entitlement would silently do nothing.
1. Turn on the iCloud capability for `com.balancedigitalllc.pocketrta` (developer portal, or the App Store Connect API `bundleIdCapabilities` from the workflow).
2. Make sure the archive carries the entitlements file before export (for example, ad-hoc sign the unsigned archive with `App.entitlements`), and check the uploaded build's entitlements in the workflow log.
3. Then add `NSUbiquitousKeyValueStore` through a small Capacitor plugin, with tests in the browser for the web side.

