# Pocket RTA roadmap

## App Store submission
The TestFlight Free / Pro preview is removed. App Review installs from the sandbox, so Pro unlocks only after a real purchase.

Still done in App Store Connect, not in the app:
- Privacy Policy URL and Support URL, once this change is on `main` and GitHub Pages has published `privacy.html` and `support.html`. The support contact is `support@balancedigitalllc.com`.
- Screenshots: iPhone with Dynamic Island (medium display) and, because the app runs on iPad, iPad 13-inch.
- App Privacy answers: Pocket RTA does not collect data.
- Submit the Pro in-app purchase with the first version. It was `READY_TO_SUBMIT` on December 17, 2026.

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

