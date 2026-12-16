# slk

A coding agent that runs on your Mac and is used from a browser, the Android web app, or the iOS app. See `docs/` for
the architecture, design system, and features.

## Run slk

slk runs as a launchd agent of your user: it starts at login, starts again after a crash, and keeps the Mac awake while
a thread works. First install dependencies (which installs the pinned Bun into `node_modules/.bin/bun`) with
`bun install`, then from the repository's folder:

|                                  |                                                   |
| -------------------------------- | ------------------------------------------------- |
| Install, or update after pulling | `./node_modules/.bin/bun run install-service`     |
| Stop until the next login        | `launchctl kill SIGTERM gui/$(id -u)/sh.hypr.slk` |
| Start again                      | `launchctl kickstart gui/$(id -u)/sh.hypr.slk`    |
| Remove                           | `./node_modules/.bin/bun run remove-service`      |

`install-service` builds slk, installs it to `~/.local/bin/slk`, writes `~/Library/LaunchAgents/sh.hypr.slk.plist`,
(re)starts it, and prints the link that signs a browser in. slk listens on `http://127.0.0.1:7718`. `remove-service`
removes the agent and the program and keeps your data.

- **Data:** `~/.slk`, readable by you alone. It is kept when slk is removed.
- **Sign-in link:** `~/.slk/link`. It holds the token: do not share it.
- **Log:** `~/.slk/logs/slk.log`, with the previous one in `slk.log.1`. It holds no token.

Only one slk can use `~/.slk` at a time: an slk started by hand while the service runs ends and says so.

**Connect a provider** in Settings (the `…` menu, or the settings at the foot of the logo's menu) → Providers →
Connect: paste an API key, which the provider checks before slk keeps it, or sign in with your subscription. Keys and
sign-ins are kept in `~/.slk/auth.json`, readable by you alone, and survive a restart. The service gets no API keys from
your shell; a key in slk's own environment (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`,
`GEMINI_API_KEY`, `XAI_API_KEY`, for example by `launchctl setenv`) is used while none is kept in Settings.

## The iOS app

On iPhones (including the iPhone Duo), slk is a native app ([docs/architecture.md](docs/architecture.md)): a SwiftUI
shell around a web view that loads the page from the host, so changes to slk itself only need `install-service` and the
page's Reload. A new build is needed only when the shell changes, and at least every 90 days, when a TestFlight build
expires. Android can use the installed web app.

It needs Xcode 27.1 or later and XcodeGen (`brew install xcodegen`). In `ios/`:

|                                |                                                                                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Build for the simulator        | `./build.sh`                                                                                                                           |
| Upload to TestFlight           | `SLK_HOST=https://… ASC_KEY_ID=… ASC_ISSUER_ID=… SLK_TEAM=… ./build.sh testflight`                                                     |
| Drill the Duo in the simulator | `TEST_RUNNER_SLK_LINK=<link> xcodebuild test -project slk.xcodeproj -scheme slk -destination 'platform=iOS Simulator,name=iPhone Duo'` |

The App Store Connect key is `~/.appstoreconnect/private_keys/AuthKey_<id>.p8`; an App Manager key cannot use Apple's
cloud signing, so the Apple Distribution certificate is in the login keychain and the profile "slk App Store" in
Xcode's folder. Each upload goes to internal TestFlight testing automatically.

To automate TestFlight uploads on GitHub Actions ([`.github/workflows/ios-testflight.yml`](.github/workflows/ios-testflight.yml),
runs on `xcode-27` every 2 months and on manual dispatch), configure these repository secrets: `SLK_HOST`, `SLK_TEAM`,
`ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY_BASE64`, `APPLE_DIST_CERT_P12_BASE64`, `APPLE_DIST_CERT_PASSWORD`, and
`APPLE_PROVISIONING_PROFILE_BASE64`.

## Google AI Ultra sign-in

Google lets each app sign in with an OAuth client of its own, and slk ships none, so the Google AI Ultra plan signs in
with a client you make once:

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (or choose one).
2. **APIs & Services → Library:** enable the **Generative Language API**.
3. **APIs & Services → OAuth consent screen:** user type **External**, publishing status **Testing**; add yourself
   under **Test users**; add the scopes `openid`, `email`, `profile` and
   `https://www.googleapis.com/auth/generative-language.peruserquota`.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID:** application type **Desktop app**. Copy
   the **Client ID** and the **Client secret**.
5. In slk, Settings → Providers → Google AI Ultra plan → Connect: paste both, Save client, then **Sign in with
   Google**.

On the Mac the sign-in finishes by itself. On a phone the last page (an address on `127.0.0.1`) does not load: copy
its address from the address bar and paste it into Settings. In testing mode Google's refresh tokens last 7 days, so
you sign in again each week; publishing the app, or having Google verify it, lifts that.

## License

MIT — see [LICENSE](LICENSE).
