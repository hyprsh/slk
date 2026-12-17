<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo-light.svg" width="72" alt="">
</picture>

# slk

**A fast, minimal coding agent that lives on your Mac.**<br>
Start it at your desk. Answer it from your phone.

[![CI](https://github.com/hyprsh/slk/actions/workflows/ci.yml/badge.svg)](https://github.com/hyprsh/slk/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-1f1f1e)](LICENSE)
![macOS on Apple silicon](https://img.shields.io/badge/macOS-Apple_silicon-1f1f1e)

[Quick start](#quick-start) · [On your phone](#on-your-phone) · [Make it yours](#make-it-yours) · [Manage slk](#manage-slk) · [Roadmap](#roadmap)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">
  <img src="docs/images/hero-light.png" alt="A thread in slk on the desktop, with code and the files it changed, beside a phone where slk asks to run a command">
</picture>

</div>

## Quick start

You need a Mac with Apple silicon and Apple's command line tools (`xcode-select --install`).

```sh
curl -fsSL https://raw.githubusercontent.com/hyprsh/slk/main/install.sh | sh
```

This downloads the source, builds it, starts slk in the background and prints a link. Then:

1. **Open the link.** It signs your browser in.
2. **Connect a provider** in Settings → Providers, with an API key or your subscription.
3. **Create a project** from a folder on your Mac, and say what you want done.

<details>
<summary>Prefer to read the code first?</summary>

<br>

```sh
git clone https://github.com/hyprsh/slk.git
cd slk
./install.sh
```

[`install.sh`](install.sh) installs the clone it is in. It fetches the [Bun](https://bun.com) version that slk is built with and changes nothing else about your system's tools.

</details>

## What you get

- **A thread that reads like a document.** Your prompts are the headings. The agent's work folds into one quiet line that you can open.
- **An inbox for agents.** Run many threads at once. slk shows which ones need you and which have news.
- **Your say first.** Commands ask before they run, and so does anything outside the project's folder. Allow one command for good, or all of them, per project.
- **Review built in.** See every changed file, read its diff and mark it reviewed.
- **Your choice of model.** Anthropic, OpenAI, Google Gemini, xAI and OpenRouter.
- **Work that survives.** Threads are saved as they go. After a crash or a restart, slk picks up where it was.
- **Small and quick.** One 79 MB executable that starts in about 14 ms and idles at about 38 MB of memory.

## On your phone

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-dark.png">
  <img src="docs/images/phone-light.png" width="760" alt="slk on a phone: the inbox, a question from the agent, and a thread">
</picture>
</div>

slk listens only on your Mac. [Tailscale](https://tailscale.com) gives your own devices a private HTTPS address for it:

```sh
tailscale serve --bg 7718
```

It prints an address such as `https://your-mac.your-tailnet.ts.net`. To sign your phone in, open that address followed by the `/#token=…` part of the link in `~/.slk/link`.

- **Android:** install the page as an app from Chrome's menu, then turn on notifications in slk's Settings.
- **iPhone:** use it in Safari, or [build the iOS app](ios/README.md) for notifications and the iPhone Duo. That needs an Apple Developer account.

> [!WARNING]
> The link holds your token, and whoever has it can run commands on your Mac. Do not share it, and do not put slk on the public internet.

## Make it yours

Everything is a plain Markdown file:

| File                                                                  | What it does                             |
| --------------------------------------------------------------------- | ---------------------------------------- |
| `~/.slk/AGENTS.md`                                                    | Instructions for every project           |
| `AGENTS.md` in a project                                              | Instructions for that project            |
| `~/.slk/commands/<name>.md`                                           | A prompt you can run as `/name`          |
| `.agents/skills/<name>/SKILL.md`, in a project or in your home folder | A skill the agent loads when it needs it |

In the composer, `/` names a command or a skill, and `@` a file or another thread.

<details>
<summary>Keyboard shortcuts</summary>

<br>

| Keys | Action                     |
| ---- | -------------------------- |
| ⌘K   | Commands and search        |
| ⌘J   | Switch threads             |
| ⌥J   | Next thread that needs you |
| ⌘⇧O  | New thread                 |
| ⌘⇧B  | Inbox and projects         |

</details>

## Manage slk

slk starts at login, restarts after a crash, and keeps your Mac awake while a thread works.

| To                        | Do this                                                               |
| ------------------------- | --------------------------------------------------------------------- |
| **Update**                | Run the install command again                                         |
| **Show the sign-in link** | `cat ~/.slk/link`                                                     |
| **Read the log**          | `tail -f ~/.slk/logs/slk.log`                                         |
| **Stop until next login** | `launchctl kill SIGTERM gui/$(id -u)/sh.hypr.slk`                     |
| **Start again**           | `launchctl kickstart gui/$(id -u)/sh.hypr.slk`                        |
| **Remove**                | `cd ~/.local/share/slk && ./node_modules/.bin/bun run remove-service` |

The source is in `~/.local/share/slk`, unless you installed from your own clone: then update with `git pull && ./install.sh`, and remove from there.

Your threads, settings and keys stay in `~/.slk`, readable by you alone. Removing slk keeps that folder and the source; delete them yourself if you want them gone.

<details>
<summary>API keys from the environment</summary>

<br>

The service does not see your shell's variables. Without a key in Settings, slk uses one from its own environment: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` or `XAI_API_KEY`. Set one with `launchctl setenv`, then stop and start slk.

</details>

<a id="google-ai-ultra-sign-in"></a>
<details>
<summary>Google AI Ultra sign-in</summary>

<br>

The other providers need no setup. The Google AI Ultra plan signs in through a Google client of your own, which you make once:

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (or choose one).
2. **APIs & Services → Library:** enable the **Generative Language API**.
3. **APIs & Services → OAuth consent screen:** user type **External**, publishing status **Testing**. Add yourself under **Test users**, and add the scopes `openid`, `email`, `profile` and `https://www.googleapis.com/auth/generative-language.peruserquota`.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID:** application type **Desktop app**. Copy the **Client ID** and the **Client secret**.
5. In slk, **Settings → Providers → Google AI Ultra plan → Connect:** paste both, choose **Save client**, then **Sign in with Google**.

On the Mac the sign-in finishes by itself. On a phone the last page (an address on `127.0.0.1`) does not load: copy its address from the address bar and paste it into Settings.

In testing mode Google's sign-in lasts 7 days, so you sign in again each week. Publishing the app, or having Google verify it, lifts that.

</details>

## Roadmap

| Milestone                                         | Theme                              |
| ------------------------------------------------- | ---------------------------------- |
| [v0.1](https://github.com/hyprsh/slk/milestone/2) | Daily use                          |
| [v0.2](https://github.com/hyprsh/slk/milestone/3) | Reliable and complete on the phone |
| [v0.3](https://github.com/hyprsh/slk/milestone/4) | Parallel work                      |
| [v0.4](https://github.com/hyprsh/slk/milestone/5) | Find your way in long threads      |
| [v0.5](https://github.com/hyprsh/slk/milestone/6) | See the result in the thread       |

## Development

```sh
bun install                              # any Bun; it fetches the pinned one, used from here on
./node_modules/.bin/bun run build        # dist/slk
./node_modules/.bin/bun run dev          # hot reloading, with data of its own in .dev
./node_modules/.bin/bun run verify       # checks and the tests your change affects
```

How it is built and why is in [architecture](docs/architecture.md), what it does in [features](docs/design/features.md), and how it looks in the [design system](docs/design/system.md).

## License

[MIT](LICENSE)
