# Flecha

An Arc-style browser for developers, built on a Chromium fork. Arc's interface ideas are rebuilt from scratch; no Arc code is used.

**Docs:** [flecha.dev/docs](https://flecha.dev/docs/)

<p align="center"><img src="docs/screenshots/main-light.png" alt="Flecha's window: the sidebar with favourites, pinned tabs, Today and Spaces, beside a GitHub page"></p>

## Why

Arc's vertical sidebar, Spaces and Peek are hard to give up, and Arc is no longer where the work is happening. Flecha is a replacement that keeps those ideas and adds tools for the people who build websites.

It is a Chromium 158 fork rather than an Electron app because Google blocks sign-in in Electron. Flecha is real Chromium, so Google sign-in, Chrome Web Store extensions and the rest of the web platform work as they do in Chrome. Flecha started as an Electron app; that version is gone from the repo (it's in the git history before the move to `chromium/`).

## Features

**Sidebar and tabs**
- A vertical sidebar with favourites, pinned tabs (with folders) and Today tabs, per Space
- Drag tabs between favourites, pinned, folders and Today
- Pinned tabs and favourites reorder by dragging; favourites fill their row, with a ring in the Space colour on the active one
- Folders from the sidebar (New Folder on the Pinned header, Move to Folder in the tab menu); folders drag, nest and have their own right-click menu. Folders and pinned tabs can take an emoji icon
- Select several tabs with ⌘-click or ⇧-click: ⌘⇧C copies all their links, ⌥⌘C as a Markdown list
- Today tabs archive themselves after 12 hours by default (1 day, 7 days, 30 days or never in Settings). Settings › Archive searches them, reopens one, forgets one or clears it
- Snooze a tab (its right-click menu, or `snooze` in the command bar) until this evening, tomorrow morning, the weekend, next week or any date and time: it leaves the sidebar and comes back in its Space's Today list as you left it, marked, without taking you there. Settings › Archive lists the snoozed tabs
- Tabs you haven't looked at for a while can go to sleep to free their memory (off unless you choose 1, 3 or 12 hours in Settings › Tabs) and load again where you left them. One that plays, is in a call, holds text or choices you may not have sent, asks before you leave it, is in a Space with its own cookies, is on a local server or has DevTools or an agent attached stays awake. A tab's menu has Put to Sleep and Never Put This Site to Sleep
- Closing a pinned tab or favourite only unloads it and sends it back to its pinned URL (double-click a favourite to do the same)
- Per-site favicons, tab muting, duplicate, copy link, Markdown link or the selection as a quote, copy a screenshot or capture the full page, Reveal Tab in Sidebar
- While a tab plays audio or video, a media card above the footer goes to it, pauses it or plays it
- On launch, the window comes back where it was

**Spaces**
- Spaces with their own colour and emoji; in dark mode the colour becomes a deep tint of the same hue
- New Spaces keep their own cookies and logins (a persistent storage partition per Space), so you can be signed in as different users side by side. The switch sits under the Space's name; imported Spaces share logins, so imported cookies still apply
- Favorites per Space (Settings › Tabs): each Space gets a favorites row of its own, opened with that Space's cookies and logins. Off by default; turning it on copies your favorites into every Space, turning it off brings them back into one row
- Compact favorites (Settings › Appearance): smaller favorite tiles, six to a row instead of four, for more room below them
- Arrange the sidebar (Settings › Appearance): hide the Pinned and Today titles, so a line parts them and the Space's name folds its pinned tabs, and put the Space's name above the favorites
- Switch with ⌃1 to ⌃9, or next and previous Space with ⌥⌘← and ⌥⌘→
- Reset Pinned Tabs puts a Space's pinned tabs back to their URLs; Spaces export to a file and import back (Settings › Tabs & Spaces)
- Daily backup of the Spaces (Settings › Tabs & Spaces, off by default): a file a day in a folder you pick, in iCloud Drive for instance; the last 30 are kept, and Import… restores one (needs the native host)
- Air Traffic Control (Settings › Tabs): rules that send links from other apps to a Space, by site or site and path
- Space notes: a notepad for each Space, from the note button in the sidebar's footer or Space Notes in the command bar. Lines that start with `- [ ]` or `- [x]` are boxes you can tick, web addresses open in a new tab, and it saves as you type, shows the same text in every window and goes with the Space (export, import, delete). Add Page to Notes in the command bar adds the page's title, address and selected text. Incognito windows keep none

**Command bar**

<p align="center"><img src="docs/screenshots/command-bar.png" alt="The command bar suggesting MDN for the query mdn grid" width="720"></p>

- ⌘T for a new tab, ⌘L for the current one; it searches open tabs, the archive and history
- Developer shortcuts: `gh owner/repo`, `gh 123` (in the current tab's repo), `npm react`, `mdn grid`, `caniuse :has`, `so ...`, and `env`
- Paste a JWT or a Unix timestamp to decode it in place
- Type `boost` to open the Boosts page
- Save This Page and Save This Site…: a copy in Downloads that opens and browses offline, with its images, styles, fonts, documents and unprotected videos (needs the native host). It follows robots.txt, leaves protected videos on the web, and marks documents as downloaded. Pages open signed in as you are; a copy stops at 10 GB (2 GB for one page)

**Peek, split view and Flechinha**
- Peek: links that open a new tab from a pinned tab or favourite show in a floating preview, and so does any link you Shift-click; a link's right-click menu offers it too. Esc or a click outside closes it, Open as Tab (⌘O) turns it into a tab. A site without https opens as a tab instead, where Chromium asks before going on
- Split view: right-click a tab, Open in Split View, drag a tab onto another tab's row, or ⌃⇧= to split with a new tab (⌃⇧- exits). Swap Sides, or drag one half to the other side, swaps them
- Flechinha: a small standalone window for a quick page (⌥⌘N), which can be sent back into the main window

<p align="center"><img src="docs/screenshots/peek.png" alt="An MDN page open in Peek over the current tab" width="720"></p>

<p align="center"><img src="docs/screenshots/split.png" alt="Hacker News and web.dev side by side in split view" width="720"></p>

**Menu bar and windows**
- Flecha's own menus: **Spaces** (switch, new, edit, separate logins, reset pinned tabs), **Tabs** (pin, folder, copy link, duplicate, mute, split, clear Today) and **Archive** (the last 10 archived tabs, and the whole archive). Chromium's Tab and Bookmarks menus are gone
- Several windows share your Spaces and tabs, and each is in a Space of its own with its own active tab, sidebar and tab history. A tab is on screen in one window: picking it in another brings its page over, as it is
- Stay On Top (Window menu or the command bar) keeps the window above other apps' windows; Settings floats with it
- Automatic picture-in-picture: a video that's playing moves to a floating player when you switch tabs or Spaces, on any site, and comes back when you return (Settings → Tabs turns it off)
- ⌘S slides the sidebar out and back in

**Boosts**
- Per-site TypeScript and CSS (`github.com.ts`, `github.com.css`, `all.css`), kept in Flecha and edited on the Boosts page. CSS applies live; scripts reload the page. ⌥⌘B edits the current site's boost

**For developers**
- Console error badge: local tabs show how many console errors they have; clicking it opens the Console
- Responsive view (⌥⌘M): the page as a phone (393px, touch, mobile user agent) next to desktop
- Running locally: dev servers listening on this Mac show up in the sidebar, named after their project folder. The section collapses, × hides a port, and Settings › Tabs turns it off
- Environments: group a project's origins (local, staging, production) in Settings; ⌥⌘E moves the page to the next one with the same path, and the address bar shows a LOCAL, STAGING or PROD badge
- Chromium's DevTools (⌥⌘I), View source (⌥⌘U), zoom and Find in page
- Coding agents (MCP): Settings, Coding agents turns on a local MCP server (127.0.0.1, token required) so Claude Code, Cursor and others can list tabs, read pages and console logs, take screenshots, click, type, run JavaScript, save or delete a Boost for one site (you see the code and confirm it first), and list or install extensions from the Chrome Web Store (an extension that asks for broad permissions still waits for you to confirm it). They can’t work on Flecha’s own pages, such as Settings. It needs the native host (see Install)
- AI: from the command bar, summarize, explain or translate the page (or what's selected on it), list what it asks you to do, or ask it questions. ⌥⌘S summarizes the page (in a Flechinha or a Peek too), and the page's right-click menu has the same for the page or a selection. A model on your own computer answers, through [Ollama](https://ollama.com), so the page isn't sent anywhere; Flecha picks an installed model, or you choose one in the window. Ollama's cloud models aren't offered, as they run on its servers
- AI on YouTube: the same works from what's said in the video, read from its captions (those a person wrote if there are any, else the automatic ones); times in the answer jump to that moment, and long videos are read part by part
- Compare tabs with AI: select two to five tabs in the sidebar (⌘-click) and right-click them, or run Compare Tabs on a split view, for a table with a column per page and a short summary. A value has to quote its page, else the cell stays "Not stated"; name what to compare if you like, and copy the table as Markdown or for a spreadsheet
- Tidy Tabs with AI, in the command bar: the same model sorts the Space's Today tabs into folders by topic, from their titles and sites alone. You see the folders first, rename them or take tabs out, and Undo Tidy Tabs puts everything back until you quit
- Help with writing: from the command bar, fix the spelling and grammar of the text field you're in (or of what's selected in it), shorten it, change its tone or translate it, with the same models. A window shows the new text beside yours with the changes marked, and the page only changes when you choose Replace; password, card and code fields are never read
- Agent sessions: Flecha tells apart the sessions of the agents that use it, by the name each gives itself, its program and the folder or device it works from (macOS). The tabs a session opens go in a folder of its own in the sidebar, beside links to yours that it used; Settings › Coding Agents has what each one did, and a button that blocks it. Every agent has the same token, so a block is no wall: an agent that hides may come back as another session, and only a new token shuts them all out
- Research by agents: `read_pages` reads up to 40 pages in one call and `web_search` searches for up to 20 things, in background tabs that close once read. A few pages at a time, two of the same site; a site that says it has had enough, or asks for a CAPTCHA, is left alone and you are told. Searches use your engine, or a service made for programs (Brave Search API with your key, or a SearXNG server; Settings › Coding Agents). Agents also take screenshots in the background, without taking the tab you are in; to click or type in a tab they bring it on screen, so you see it

**Privacy and the rest of the browser**

<p align="center"><img src="docs/screenshots/main-dark.png" alt="Flecha in dark mode, with the Space colour turned into a deep tint" width="720"></p>

- Built-in ad and tracker blocking (EasyList and EasyPrivacy as declarativeNetRequest rules, plus element hiding), toggled in Settings
- A warning before dangerous sites (phishing, malware), from the lists [malware-filter](https://gitlab.com/malware-filter) puts together twice a day out of OpenPhish, PhishTank, IPThreat and URLhaus. They are looked up on your computer, so nobody learns what you open. On by default (Settings › Privacy)
- Refuse cookie banners: Flecha clicks "Reject all" for you (or "Only necessary" where that is all there is), on the common consent platforms and on banners whose button plainly refuses. It never accepts more, so a banner that can't be refused stays on screen. Off by default (Settings, Privacy), with an exception per site in the site menu
- Block third-party cookies, and clear browsing data by time range (Spaces with their own logins included)
- Connection (Settings › Connection): send pages through Tor, a SOCKS5, HTTP or HTTPS proxy (with a login), a WireGuard file (with `wireproxy`), or Tor and a proxy in a row, with a drawing of who sees what. If a part of the way stops working, pages wait and say why; they never go out directly instead
- VPN providers (Settings › Connection): with an account at NordVPN, Proton VPN (its free plan too), Mullvad, Surfshark, Private Internet Access, IVPN or Windscribe, choose the provider and Flecha says where to get the login or the WireGuard file, and fills in the rest. Their app isn't needed; a WireGuard file still needs `wireproxy`
- Tailscale in some Spaces and tabs only (Settings › Connection): the devices of your Tailscale network, and local addresses you add (`192.168.1.0/24`, `nas.local`), open in the Spaces and tabs you allow and are refused in the rest of Flecha. It uses the Tailscale your computer already runs, or one that Flecha runs for itself (`brew install tailscale`, on a Mac with no proxy set in macOS), without connecting the computer. In an allowed Space, the command bar opens your devices by name
- Tor windows and onion sites: New Tor Window (command bar) opens a Flecha of its own that sends everything through Tor and forgets it all once closed, with another circuit for each site, New Circuit and New Identity; this computer's own addresses (`localhost`) don't open there. New Private Window does the same through your proxy; incognito windows can't be trusted to, so they open nothing while normal windows don't go direct. `.onion` addresses open there, or in normal windows that go through Tor, and the sidebar offers a site's onion version. Flecha runs the `tor` already on your Mac (Homebrew's or Tor Browser's). It hides your address, but doesn't make you as hard to recognize as Tor Browser does
- Check My Connection shows the address sites see, and whether WebRTC or name lookups go around the connection
- While browsing (Settings › Privacy): remove trackers from addresses, hide where you come from, Global Privacy Control, no click reports, no scripts in Tor windows, and forget history, cookies or the cache between sessions
- Copied links lose their trackers (`utm_*`, `fbclid`, `gclid`, and YouTube, Spotify, X and Amazon share ids) in Copy Link, Copy as Markdown Link and the quote; the rest of the link stays byte for byte. On by default, Settings › Privacy turns it off
- Search by meaning, off until you turn it on (Settings › Privacy): the command bar also finds pages you've seen from what they're about, in other words than their title. A model on your computer reads them through [Ollama](https://ollama.com) (`embeddinggemma`, or `nomic-embed-text` for English); what is kept stays in your profile, can be erased, and leaves out incognito, onion sites, pages with a password field, and most bank, mail and health sites and Brazil's gov.br. A Space with separate logins keeps its pages to itself
- Search my history for…, at the bottom of the command bar: describe a page in any words, and the AI model you use gives the words its title may have, which Flecha looks for in your history. The model gets what you typed and nothing of your history
- Flecha keeps its encryption key in its own Keychain item, "Flecha Safe Storage", rather than Chromium's shared one, so a Mac with Chromium or another fork isn't asked to let Flecha into that app's key. Profiles from 0.1.3 or earlier carry the old key over once: macOS asks one time after the update (Always Allow), and you stay signed in
- Downloads that need you say so in the sidebar: a file that came over plain http has Keep and Delete, and one from an incognito window says that it waits for its Save dialog
- Reader Mode (command bar, or the button beside the address): the page's article alone, with your choice of text size, width, font and background. Esc goes back to the page where you left it
- Dark Mode for sites that have none: per site (command bar, or the button beside the address), or on every site while Flecha is dark (Settings › Appearance). Sites that are dark already are left alone
- Incognito windows get the same Flecha frame, with one in-memory Space that is forgotten when the last incognito window closes
- Import bookmarks, history and cookies (so you stay signed in) from other browsers, and Arc's sidebar (needs the native host): Spaces keep their colour and icon, and Spaces from other Arc profiles get their own logins. Chromium browsers' cookies are decrypted with the key in your keychain, so macOS asks first. Safari needs Full Disk Access: Settings › Import opens that list in System Settings
- Settings › Passwords: Chromium's switches for saving passwords and filling addresses and cards, its saved passwords and passkeys, and bringing passwords over from Chrome or Apple Passwords in a CSV file, with a reminder to delete the file
- Apple Passwords on macOS: Fill from Apple Passwords (command bar, or right-click the key) puts the cursor in the sign-in field and points to macOS's own Edit › AutoFill › Passwords…, which macOS also offers in web pages; Open Apple Passwords opens the app. Apple's iCloud Passwords extension can't connect until Apple approves Flecha as a browser (`com.apple.developer.web-browser.public-key-credential`)
- A key in the address bar on pages with a sign-in or sign-up form: it opens Chromium's list of saved accounts on the field, or types a strong password; on a page that asks for a one-time code, it types the one in the message or code you copied. What Flecha types stays in the page's own frames, never another site's inside it unless you right-click there. Also in Flechinha, the command bar (Fill Password, Suggest a Strong Password, Paste One-Time Code, Passwords for This Site) and the right-click menu. Chromium fills and saves passwords in tabs only, so on a sign-in form Peek offers Open as Tab to Sign In
- Torrents (Settings, Downloads): magnet links you click and `.torrent` files you download go to your own qBittorrent, Transmission or, on a Mac, whatever app macOS has for them, after you confirm. The downloads panel shows how they get on, and pauses, resumes or removes them. Off until you choose an app; Flecha downloads no torrent itself
- Automatic subtitles (Settings › Subtitles): whisper.cpp, on your computer, writes down what a page says, live over the video or for the whole video in one go, translated to English if you like, and saves it as .srt or .vtt. It needs `brew install whisper-cpp` and a model, which Settings finds or downloads when you ask (and the native host)
- Chrome extensions: install from the Chrome Web Store, without its "Switch to Chrome" banner; their buttons appear under the address bar
- Extensions that talk to a desktop app (1Password and other password managers): Flecha also finds the native messaging hosts those apps register with Chrome, Chromium, Arc, Brave, Edge or Vivaldi, so they need no setup of their own. That includes the hosts installed for the whole Mac. The one macOS puts there for Apple Passwords is found too, but macOS only starts it for browsers Apple has approved, so the iCloud Passwords extension can't fill in your Apple passwords in Flecha yet. An app that checks which browser is calling has to be told to trust Flecha; in 1Password that is Settings, Browser, Add browser
- Glass, in Settings › Appearance: the sidebar, tabs, menus, command bar and Settings as frosted glass cut from the Space's colour, in three strengths; off while macOS reduces transparency
- Light, dark or system theme; Flecha's shortcuts can be re-recorded in Settings (except a few Chromium keeps, like ⌘T and ⌘W) (⌘/ lists them)
- When Chromium turns graphics acceleration off (its graphics process hung or crashed three times in a few minutes), the sidebar says so once, with a button that restarts Flecha (on macOS), since until then 3D and maps are missing on every site; after the restart it says whether they are back
- Settings (⌘,): importing from other browsers, search engine (Google, DuckDuckGo, Bing, Brave, Kagi, Ecosia), ad blocking, default browser, Peek behaviour, shortcuts, environments
- English or French interface (Settings › General): the system's language by default, changed at once without a restart

Not there yet in the Chromium build: choosing the downloads folder from Settings.

### Netflix, Disney+ and other DRM sites

Flecha doesn't include Widevine, the DRM that Netflix, Disney+, Prime Video, Max, Hulu, Apple TV+, Spotify's web player and other streaming services require. Google only licenses Widevine to browsers that pay for a certification (VMP), and Flecha is free and open source with no paid parts. On those sites the sidebar says so once and offers to open the page in Safari. On a Mac, Settings › Tabs › Streaming Sites can send them to Safari by itself: a link to one opens there and its tab in Flecha closes, for a list of sites you can change. Everything else plays as in Chrome, including YouTube, Twitch and H.264/AAC video such as X's.

## Install

1. Download the latest `Flecha-<version>.dmg` from [Releases](https://github.com/lucianodiisouza/flecha-browser/releases) (or [flecha.dev](https://flecha.dev)). Flecha runs on **Apple silicon and Intel Macs**, macOS 13 or newer: take `Flecha-<version>.dmg` for Apple silicon (M1 and later) or `Flecha-<version>-x64.dmg` for Intel. Releases are signed with a Developer ID and notarized by Apple. Flecha keeps itself up to date with Sparkle.
2. Open the dmg and drag Flecha onto Applications.

<p align="center"><img src="docs/screenshots/installer.png" alt="The Flecha disk image: the app beside the Applications folder" width="560"></p>

Browsers can't read other browsers' files or open a local port, so Flecha ships a small native messaging host (a bundled Node, in the app) for importing from other browsers and Arc and for the coding-agent MCP server. Flecha registers it with Chromium for its profile folder each time it starts, so moving the app is fine. It allows only Flecha's own shell extension to talk to it. If Settings › Import or Coding Agents says the helper isn't registered, quit and reopen Flecha.

## Build from source

You need:

- macOS on Apple Silicon, with Xcode (and its command line tools), or Windows 11 on x64 (see [Windows](#windows))
- [depot_tools](https://commondatastorage.googleapis.com/chrome-infra-docs/flat/depot_tools/docs/html/depot_tools_tutorial.html) on your `PATH`
- a Chromium checkout at the version Flecha targets (160), with plenty of disk (100 GB or more) and several hours for a first build
- Node 22.5 or newer (the native host uses `node:sqlite`) and `npm ci` at the repo root

Fetching the Chromium checkout isn't scripted here; follow Chromium's [macOS build instructions](https://chromium.googlesource.com/chromium/src/+/main/docs/mac_build_instructions.md). Build on an APFS volume: `env.sh` expects the checkout on APFS because siso treats every output as stale on HFS+ (one-second file times) and rebuilds everything.

`chromium/scripts/env.sh` says where things live, and every script reads it. Override with `CHROMIUM_SRC` (the checkout's `src`), `DEPOT_TOOLS`, `FLECHA_DISK`, `FLECHA_VOLUME` and `FLECHA_PROFILE` (the dev profile). Its defaults assume a disk image that it mounts for you, so set these for your own layout.

### The dev loop

```bash
npm ci
chromium/scripts/build.sh              # apply.sh (branding and patches), then autoninja -C out/Dev chrome
chromium/scripts/run.sh                # launch out/Dev/Flecha.app with its own profile
node chromium/shell/build.mjs          # shell-only change: rebuild, then relaunch run.sh
npm run typecheck
```

`apply.sh` is safe to run again: it first resets every file it touches. The dev build is a component build, so a change relinks one small library. `run.sh` loads the shell from `chromium/shell/dist` through `--flecha-shell-dir`, so UI work needs no Chromium build at all (`npm run shell:watch` rebuilds on save).

### Windows

The Windows port is a work in progress ([#71](https://github.com/lucianodiisouza/flecha-browser/issues/71)); no release is published yet.

Follow Chromium's [Windows build instructions](https://chromium.googlesource.com/chromium/src/+/main/docs/windows_build_instructions.md) for Visual Studio, the Windows SDK and the checkout, on an NTFS volume. Then run the same scripts from Git Bash, which comes with [Git for Windows](https://git-scm.com/download/win):

```bash
export FLECHA_DISK=/d/flecha            # holds depot_tools/ and chromium/src; /c/flecha by default
npm ci
node chromium/shell/build.mjs
chromium/scripts/build.sh               # builds out/Dev/chrome.exe
chromium/scripts/run.sh
```

`out/Dev` needs its GN args once, before the first build: copy `chromium/build/dev.gn` to `out/Dev/args.gn` in the checkout and run `gn gen out/Dev` there. If you cloned this repo before it had a `.gitattributes`, clone it again: patches and scripts checked out with CRLF line endings don't work.

### Release

```bash
export FLECHA_SIGN_IDENTITY="Developer ID Application: Your Name (TEAMID)"
export FLECHA_NOTARY_PROFILE=flecha-notary   # made once with: xcrun notarytool store-credentials
export FLECHA_PROVISIONING_PROFILE=~/flecha.provisionprofile   # optional: passkeys on the Mac, see below
chromium/scripts/build-release.sh --dmg
```

`build-release.sh` builds the shell, applies the patches, stages the shell into the checkout, writes `out/Release/args.gn` from `chromium/build/release.gn`, builds (3 to 6 hours, resumable) and calls `package-release.sh`. That copies the app, adds the native host with its Node, signs everything innermost first (hardened runtime, timestamp and Chromium's entitlements when `FLECHA_SIGN_IDENTITY` is set; ad hoc otherwise), makes the dmg with an installer window, and with `FLECHA_NOTARY_PROFILE` notarizes it and staples the ticket. `FLECHA_PROVISIONING_PROFILE` is a Developer ID provisioning profile for Flecha's App ID: the app gets the passkey entitlements it grants, and the script says which. Passkeys from iCloud Keychain need `com.apple.developer.web-browser.public-key-credential`, which the team's Account Holder asks Apple for; Chromium's own, with Touch ID, need Keychain Sharing on the App ID and `MAC_TEAM_ID` in `chromium/branding/BRANDING` before building. Releases build for `target_cpu = "arm64"`; `FLECHA_ARCH=x64` builds the Intel app into `out/Release-x64` instead. Both include H.264 and AAC (`proprietary_codecs`, `ffmpeg_branding = "Chrome"`), since many sites only serve video in those formats.

On Windows, in Git Bash:

```bash
chromium/scripts/build-release-windows.sh
```

It builds the same way and packs the app, the shell and the native host with its Node into Chromium's own installer, `out/Release-windows-x64/flecha-release/Flecha-<version>-windows-x64.exe`. The installer needs no administrator rights, installs for the current user into `%LOCALAPPDATA%\Flecha Browser\Application`, and updates an older Flecha in place, even an open one. It isn't signed yet, so SmartScreen warns about it.

Releases update themselves with [WinSparkle](https://winsparkle.org), from the same kind of feed and with the same key as Sparkle on the Mac. The key is in the release signer's Keychain, so copy the installer to that Mac and run `make-appcast.sh` and `publish-release.sh` there with `FLECHA_ARCH=windows-x64`.

## Repo layout

```
chromium/
  patches/       the native changes to Chromium, as numbered unified diffs
  branding/      app icon, logo, BRANDING, the dmg background
  build/         dev.gn and release.gn (the GN args)
  scripts/       apply, build, run, env, build-release, package-release,
                 install-native-host, dmg-layout.py
  shell/         the MV3 component extension that draws the window
    background.ts   service worker: the Store, tabs, windows
    features/       ad blocking, boosts, console errors, cookie banners, local servers, responsive view
    ui/             sidebar, command bar, settings and Flechinha pages
    lib/            URLs, shortcuts, environments, settings rules, tab manager
  shared/        types and the sidebar model, used by the shell and the host
  native-host/   the native messaging host (Node)
```

## Architecture in brief

Flecha is Chromium plus two layers: a small set of patches, and an extension that draws the browser.

```mermaid
flowchart LR
  subgraph Chromium["Chromium 158 + Flecha patches"]
    Frame["Window frame view<br/>(hides tab strip and toolbar)"]
    API["chrome.flechaPrivate"]
  end
  subgraph Shell["Shell (MV3 component extension)"]
    BG["background.ts<br/>Store, tabs, features"]
    FP["Frame page<br/>sidebar, command bar"]
  end
  Host["Native host (Node)<br/>import, MCP server"]
  Frame -- "hosts" --> FP
  FP <--> BG
  BG <--> API
  BG <-- "native messaging" --> Host
```

- **Patches** (`chromium/patches/`) change what only Chromium can: hide the tab strip and toolbar, draw Flecha's own window frame and traffic lights, round the page area, add Peek, Flechinha windows, split ratio, a storage partition per Space, and so on.
- **The shell** is a Manifest V3 extension loaded as a component extension, so it can't be removed or turned off. Its service worker (`background.ts`) owns the Store and the tabs; everything the user sees is shell HTML and TypeScript. The Store is one for every window; each window has a view of it (`WindowView`: its Space, its active tabs), and a command acts on the window it came from.
- **The frame page** is a shell page that Chromium's frame view hosts around the web contents. It draws the sidebar and command bar, and its drag regions move the window.
- **`chrome.flechaPrivate`** (`shell/flechaPrivate.d.ts`) is the private extension API the patches add, for what the standard APIs lack: frame state, shortcuts, theme, split ratio, Peek, Flechinha, partitions, DevTools, the find bar and default-browser. It is available to the shell only.
- **The native host** does what an extension can't: read other browsers' bookmarks and history, serve MCP to coding agents on 127.0.0.1, and quit Flecha and open it again (macOS).

## Status and roadmap

Flecha is early software, used daily by its author. Next:

- 3 to 4 pane splits
- Choosing the downloads folder in the Chromium build

## Contributing

Bug reports and patches are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md) for setup, how patches work, and the commit style.

## License

Flecha's own code is released under the [MIT license](LICENSE). Flecha is built on [Chromium](https://www.chromium.org/); Chromium and its third-party components keep their own BSD-style and other licenses, and those notices apply to the browser builds. Flecha is not affiliated with or endorsed by Google, Arc or The Browser Company.
