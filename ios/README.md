# The iOS app

A native SwiftUI shell around a web view that loads the page from your host ([architecture](../docs/architecture.md)). Changes to slk itself only need a new install on the Mac and the page's Reload. A new build is needed only when the shell changes, and at least every 90 days, when a TestFlight build expires.

It needs Xcode 27.1 or later and XcodeGen (`brew install xcodegen`). In `ios/`:

|                                |                                                                                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Build for the simulator        | `./build.sh`                                                                                                                           |
| Upload to TestFlight           | `SLK_HOST=https://… ASC_KEY_ID=… ASC_ISSUER_ID=… SLK_TEAM=… ./build.sh testflight`                                                     |
| Drill the Duo in the simulator | `TEST_RUNNER_SLK_LINK=<link> xcodebuild test -project slk.xcodeproj -scheme slk -destination 'platform=iOS Simulator,name=iPhone Duo'` |

`SLK_HOST` is the address the app opens. Under a team other than slk's, change the bundle identifiers in `project.yml` and `build.sh` to your own.

## Signing

The App Store Connect key is `~/.appstoreconnect/private_keys/AuthKey_<id>.p8`. An App Manager key cannot use Apple's cloud signing, so the Apple Distribution certificate is in the login keychain and the profiles "slk App Store" and, for the widget extension, "slk Widgets App Store" in Xcode's folder. Each upload goes to internal TestFlight testing automatically.

## Notifications

The host sends them with your team's APNs key, `~/.slk/apns/AuthKey_<id>.p8`, and `~/.slk/apns/config.json`, which holds `keyId`, `teamId` and `topic` (the bundle identifier). Without them the app works, but gets no notifications.

## Uploads from GitHub Actions

[`ios-testflight.yml`](../.github/workflows/ios-testflight.yml) uploads a build every 2 months and on manual dispatch. It needs these repository secrets: `SLK_HOST`, `SLK_TEAM`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY_BASE64`, `APPLE_DIST_CERT_P12_BASE64`, `APPLE_DIST_CERT_PASSWORD` and `APPLE_PROVISIONING_PROFILE_BASE64` (the app's profile; it downloads the widget extension's).
