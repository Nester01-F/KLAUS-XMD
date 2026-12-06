<div align="center">
 
<img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=12,20,24&height=250&section=header&text=KLAUS%20XMD&fontSize=78&fontColor=ffffff&animation=twinkling&fontAlignY=36&desc=The%20Ultimate%20WhatsApp%20Bot%20Experience&descAlignY=58&descSize=18" alt="KLAUS XMD" width="100%"/>

<img src="https://readme-typing-svg.demolab.com?font=Orbitron&weight=900&size=26&duration=2500&pause=800&color=A855F7&center=true&vCenter=true&width=760&lines=Welcome+to+KLAUS+XMD;90%2B+Powerful+Commands;9+Menu+Styles+%7C+Blood+%7C+Neon+%7C+Cyber;Antilink+%26+Antispam+Built-in;Auto+View+%7C+React+%7C+Typing+%7C+Bio+%7C+Online;Deploy+Anywhere+in+Minutes" alt="Typing SVG"/>

<br/>

<img src="https://img.shields.io/badge/VERSION-1.0.0-ff00c8?style=for-the-badge&logo=opsgenie&logoColor=white" alt="Version"/>
<img src="https://img.shields.io/badge/NODE-20%2B-00ff88?style=for-the-badge&logo=node.js&logoColor=white" alt="Node"/>
<img src="https://img.shields.io/badge/BAILEYS-MULTI--DEVICE-22d3ee?style=for-the-badge&logo=whatsapp&logoColor=white" alt="Baileys"/>
<img src="https://img.shields.io/badge/COMMANDS-90%2B-a855f7?style=for-the-badge" alt="Commands"/>
<img src="https://img.shields.io/badge/MADE%20IN-KENYA%20%F0%9F%87%B0%F0%9F%87%AA-ff0055?style=for-the-badge" alt="Made in Kenya"/>

<img src="https://img.shields.io/github/stars/Nester01-F/KLAUS-XMD?style=social" alt="Stars"/>
<img src="https://img.shields.io/github/forks/Nester01-F/KLAUS-XMD?style=social" alt="Forks"/>
<img src="https://img.shields.io/github/watchers/Nester01-F/KLAUS-XMD?style=social" alt="Watchers"/>
<img src="https://img.shields.io/github/last-commit/Nester01-F/KLAUS-XMD?style=flat-square&color=a855f7&label=last%20update" alt="Last commit"/>

<br/><br/>

<img src="https://files.catbox.moe/yy3b05.jpg" alt="KLAUS XMD" width="620"/>

<br/><br/>

**[🔑 Get Session](#-step-1-get-your-session-id) &nbsp;•&nbsp; [🚀 Deploy](#-step-2-deploy) &nbsp;•&nbsp; [📦 Features](#-feature-highlights) &nbsp;•&nbsp; [🎨 Menu Styles](#-menu-styles) &nbsp;•&nbsp; [🛠️ Troubleshooting](#%EF%B8%8F-troubleshooting) &nbsp;•&nbsp; [👨‍💻 Developer](#-developer)**

</div>

<br/>

<div align="center">

| ⚡ **90+** | 🎨 **9** | 🎭 **109** | 🔌 **Hot-reload** | 🛡️ **3-Strike** |
|:-:|:-:|:-:|:-:|:-:|
| commands | menu styles | text effects | plugins | group guard |

</div>

<br/>

## ⚡ How it works

```mermaid
flowchart LR
    A([🔑 Get Session ID]) --> B([⚙️ Set SESSION_ID])
    B --> C([🚀 Deploy])
    C --> D([✅ Online card in your WhatsApp])
    D --> E([💬 Send .menu])
```

<br/>

## 🔑 Step 1: Get your Session ID

<div align="center">

| 🟢 Pair Site 1 | 🟢 Pair Site 2 |
|:-:|:-:|
| [![Session 1](https://img.shields.io/badge/GET%20SESSION-CLICK%20HERE-00ff88?style=for-the-badge&logo=whatsapp&logoColor=white)](https://klaus-xmd-kge2.onrender.com/) | [![Session 2](https://img.shields.io/badge/GET%20SESSION-CLICK%20HERE-22d3ee?style=for-the-badge&logo=whatsapp&logoColor=white)](https://klaus-session-pair.vercel.app) |

</div>

1. Open a pair site and choose **Pairing Code** or **QR Code**.
2. In WhatsApp go to **Settings → Linked Devices → Link a Device**.
3. Enter the code (or scan the QR). Your **SESSION_ID** appears on the page **and is sent to your own WhatsApp chat**.

> [!CAUTION]
> Your SESSION_ID gives full access to your WhatsApp account. **Never share it, post it in logs or issues, or commit it to GitHub.** If it leaks, unlink the device in *Linked Devices* and generate a new one.

<br/>

## 🚀 Step 2: Deploy

<div align="center">

[![Deploy on Railway](https://img.shields.io/badge/Deploy%20on-Railway-8B5CF6?style=for-the-badge&logo=railway&logoColor=white)](https://railway.app/new/template?template=https://github.com/Nester01-F/KLAUS-XMD)
[![Deploy on Heroku](https://img.shields.io/badge/Deploy%20on-Heroku-430098?style=for-the-badge&logo=heroku&logoColor=white)](https://heroku.com/deploy?template=https://github.com/Nester01-F/KLAUS-XMD)
[![Deploy on Render](https://img.shields.io/badge/Deploy%20on-Render-46E3B7?style=for-the-badge&logo=render&logoColor=white)](https://render.com/deploy?repo=https://github.com/Nester01-F/KLAUS-XMD)
[![Deploy on Koyeb](https://img.shields.io/badge/Deploy%20on-Koyeb-121212?style=for-the-badge&logo=koyeb&logoColor=white)](https://app.koyeb.com/deploy?type=git&repository=github.com/Nester01-F/KLAUS-XMD)

</div>

### 🔧 Environment variables

| Variable | Required | What it is |
|:--|:-:|:--|
| `SESSION_ID` | ✅ | The Session ID from Step 1 |
| `OWNER_NUMBER` | ➖ | Your number with country code, no `+` (e.g. `2547XXXXXXXX`) |

<details>
<summary><b>⚙️ Optional settings</b> (all have sensible defaults)</summary>

<br/>

| Variable | Default | What it does |
|:--|:--|:--|
| `MENU_THEME` | `blood` | Starting menu style (change anytime with `.menustyle`) |
| `BOT_TIMEZONE` | `Africa/Nairobi` | Time zone for the menu clock and match times |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `WOLVAREX_KEY` | built-in | API key for the TextPro text effects |
| `PREXZY_APIKEY` | none | API key for the download and sports API, if you have one |
| `YTDLP_COOKIES` | `./cookies.txt` | Path to the YouTube cookies file (see [Troubleshooting](#%EF%B8%8F-troubleshooting)) |
| `YTDLP_COOKIES_B64` | none | The same cookies as base64, for hosts where you can't upload files |
| `YTDLP_PROXY` | none | Proxy for YouTube downloads, e.g. `http://user:pass@host:port` |
| `YTDLP_PATH` | auto | Use your own `yt-dlp` binary instead of the automatic one |

</details>

### 💻 Run it yourself

```bash
git clone https://github.com/Nester01-F/KLAUS-XMD.git
cd KLAUS-XMD
npm install
SESSION_ID="your_session_id" node index.js
```

No session yet? Run `node index.js` with no `SESSION_ID` and choose **QR** or **Pairing Code** in the terminal.

> [!TIP]
> Stickers and video downloads need `sharp`, `node-webpmux` and **ffmpeg**. If your host has no ffmpeg, run `npm i ffmpeg-static` and the bot uses that automatically. `yt-dlp` is downloaded by the bot itself the first time it is needed.

<details>
<summary><b>🟣 Heroku notes</b></summary>

<br/>

The `Procfile` runs the bot as a **worker**, so turn the web dyno off and the worker on:

```bash
heroku ps:scale web=0 worker=1
heroku config:set SESSION_ID="your_session_id"
heroku logs --tail
```

Run **one copy per session**. Two bots on the same Session ID log each other out.

Heroku's disk is wiped on every restart. That is fine for the bot, but saved YouTube cookies disappear, so use the `YTDLP_COOKIES_B64` variable there.

</details>

<br/>

## 🌟 Why KLAUS XMD?

<table>
<tr>
<td width="50%" valign="top">

### ⚡ Fast &amp; Reliable
- Multi-device **Baileys** core
- Hot-reload plugins, no restart needed
- Smart reconnect with backoff
- Built-in keep-alive pings
- **Always Online** mode

### 🛡️ Group Guard
- **Antilink**: detects and deletes links
- **Antispam**: rate-limits spammers
- **3-Strike System**: auto-kick after warnings
- **Per-group settings** for every chat

</td>
<td width="50%" valign="top">

### 🤖 Automation
- **Auto status**: view and react in one switch
- Auto react to commands
- Auto read, auto typing, auto bio
- Auto block and call rejection

### 🎨 Beautiful Output
- **9 switchable menu styles**
- Image-backed command cards
- Time-of-day greetings
- Online card sent on startup

</td>
</tr>
</table>

<br/>

## 📦 Feature Highlights

<div align="center">

| 🎯 Category | 🔥 Power |
|:-----------:|:---------|
| **Downloaders** | YouTube · TikTok · Instagram · Facebook · Spotify · Twitter · Pinterest |
| **AI Tools** | GPT · Gemini · Image Generation · Summarizer |
| **Stickers** | Image / Video / GIF → Sticker with **your own pack name** · Take any sticker · Sticker → Image / Video |
| **Text Effects** | **109 TextPro styles**: neon, fire, chrome, glitter, 3D and more |
| **Sports** | Live scores, today's fixtures and leagues |
| **Group Admin** | Kick · Promote · Tagall · Mute · Antilink · Antispam |
| **Automation** | Auto status · react · read · typing · bio · online · block |
| **Owner Tools** | View-once saver · Menu styles · YouTube cookies · Toggles for everything |
| **Tools** | Weather · Translate · QR · Time · Lyrics · Currency · IP Lookup |
| **Fun** | Memes · Jokes · 8Ball · Ship · Dice · Coin Flip |

</div>

```mermaid
mindmap
  root((KLAUS XMD))
    Downloaders
      YouTube
      TikTok
      Facebook
      Spotify
    Stickers
      Sticker maker
      Take
      To image
      To video
    Automation
      Auto status
      Always online
      Auto bio
      Auto typing
    Group Guard
      Antilink
      Antispam
      3 strikes
    Text Effects
      109 styles
    Sports
      Live scores
      Fixtures
```

Send **`.menu`** in any chat to see everything the bot can do.

<br/>

## ⌨️ Popular commands

<div align="center">

| Command | What it does |
|:--|:--|
| `.play faded` | Audio from YouTube, with a SoundCloud backup if YouTube is blocked |
| `.ytmp4 <link>` | Video download (up to 10 minutes) |
| `.tiktok <link>` · `.fb <link>` · `.spotify <link>` | Download from TikTok, Facebook and Spotify |
| `.sticker` · `.sticker Pack\|Author` | Turn an image, video or GIF into a named sticker |
| `.take` | Put your name on someone else's sticker |
| `.toimg` · `.tovid` | Sticker back to an image or a video |
| `.textpro neon-blue Hello` | One of 109 text effects (or shortcuts like `.firetext`) |
| `.livescore` · `.live` · `.fixtures` | Football scores and matches |
| `.autostatus on` | Auto view and react to statuses |
| `.alwaysonline on` | Stay online all the time |
| `.menustyle preview` | See every menu style, then pick one |

</div>

<br/>

## 🎨 Menu styles

Change the look of your bot with **`.menustyle <name>`**. Send **`.menustyle preview`** to see them all side by side.

<div align="center">

| 🩸 `blood` | 🔷 `cyber` | ✦ `neon` | 👑 `royal` |
|:-:|:-:|:-:|:-:|
| **🔥 `flame`** | **🌊 `ocean`** | **💻 `matrix`** | **✨ `sparkle`** |

*…and a clean `minimal` style.*

</div>

<details>
<summary><b>🩸 See the Blood style (default)</b></summary>

<br/>

```
█▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀█
  🩸 𝕶 𝕷 𝕬 𝖀 𝕾   𝖃 𝕸 𝕯 🩸
🩸▄▄🩸▄▄▄🩸▄▄🩸▄▄▄🩸▄▄🩸
 🌆 Good evening, Felix!
 Thirsty for commands. 🩸

┏━━ 🩸 𝕯𝕺𝖂𝕹𝕷𝕺𝕬𝕯𝕰𝕽𝕾 🩸 5
┃ 🩸 .fb
┃ 🩸 .play
┃ 🩸 .spotify
┃ 🩸 .tiktok
┃ 🩸 .ytmp4
┗━━🩸━━━🩸━━━━🩸━━🩸
```

</details>

<details>
<summary><b>🔷 See the Cyber style</b></summary>

<br/>

```
◢◤◢◤◢◤◢◤◢◤◢◤◢◤◢◤◢◤◢◤
  🔥 𝕶 𝕷 𝕬 𝖀 𝕾   𝖃 𝕸 𝕯 🔥
◥◣◥◣◥◣◥◣◥◣◥◣◥◣◥◣◥◣◥◣

╭─⟪ 📥 𝗗𝗢𝗪𝗡𝗟𝗢𝗔𝗗𝗘𝗥𝗦 ◆ 5 ⟫
│ ➤ .fb
│ ➤ .play
│ ➤ .spotify
│ ➤ .tiktok
│ ➤ .ytmp4
╰───────────────◆
```

</details>

<br/>

## 📸 Preview

<div align="center">

| 🎨 Menu | ⚡ Alive | 👑 Developer |
|:-------:|:--------:|:-------------:|
| <img src="https://files.catbox.moe/lusgnl.jpg" width="230" alt="Menu"/> | <img src="https://files.catbox.moe/maj8xu.jpg" width="230" alt="Alive"/> | <img src="https://files.catbox.moe/ndm2q0.jpg" width="230" alt="Developer"/> |

</div>

<br/>

## 🛠️ Troubleshooting

<details>
<summary><b>❌ "YouTube is blocking this bot's server"</b></summary>

<br/>

YouTube sometimes asks servers to "sign in to confirm you're not a bot". `.play` has a SoundCloud backup, but `.ytmp4` needs a logged-in session:

1. In a **private browser window**, sign in to YouTube with a **spare Google account**.
2. In the same window, open `youtube.com/robots.txt`.
3. Export your cookies with a cookies.txt extension, then close the window.
4. **Send the `cookies.txt` file to your bot's chat** with the caption `.setcookies`.
5. Check it with `.cookiestatus`, then delete the file from the chat.

Cookies expire after a while, so repeat this when downloads start failing again. A residential proxy (`YTDLP_PROXY`) or running the bot from a home connection also works.

</details>

<details>
<summary><b>🖼️ Stickers are blank or have no name</b></summary>

<br/>

Stickers need `sharp` and `node-webpmux` (both installed with `npm install`) and **ffmpeg** for videos and GIFs. If the host has no ffmpeg, run `npm i ffmpeg-static`. WhatsApp caches stickers it has already shown, so create a **new** sticker to see a name change.

</details>

<details>
<summary><b>📡 Auto status is not reacting</b></summary>

<br/>

- Turn it on with `.autostatus on` and check `.automation` for **Status listener: ACTIVE**.
- In WhatsApp **Settings → Privacy**, make sure **Read receipts** is on. Without it, status views do not register.
- The bot only reacts to statuses that are less than 30 minutes old.

</details>

<details>
<summary><b>🔄 Two bots keep logging each other out</b></summary>

<br/>

Run only **one copy per Session ID**. If you deploy to a second host, stop the first one.

</details>

<br/>

## 🔒 Keep it safe

Add these to your `.gitignore` so secrets never reach GitHub:

```gitignore
.env
cookies.txt
bin/
logs/
```

Your **SESSION_ID**, your **API keys** and your **YouTube cookies** all give access to your accounts. Set them as environment variables on your host and never paste them into code, issues or screenshots.

<br/>

## 👨‍💻 Developer

<div align="center">

<img src="https://files.catbox.moe/ndm2q0.jpg" width="150" alt="Warrior Felix"/>

### 🥷 Warrior Felix

**Founder · KLAUS TECH · Nairobi, Kenya 🇰🇪**

<a href="https://wa.me/254701881604"><img src="https://img.shields.io/badge/WhatsApp-%2B254%20701%20881%20604-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" alt="WA1"/></a>
<a href="https://wa.me/254725391914"><img src="https://img.shields.io/badge/WhatsApp-%2B254%20725%20391%20914-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" alt="WA2"/></a>
<a href="https://github.com/Nester01-F"><img src="https://img.shields.io/badge/GitHub-Nester01--F-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub"/></a>

<br/><br/>

<img src="https://github-readme-stats.vercel.app/api/pin/?username=Nester01-F&repo=KLAUS-XMD&theme=radical&hide_border=true" alt="KLAUS-XMD repo card"/>

</div>

<br/>

## ❤️ Support the Project

<div align="center">

If **KLAUS XMD** helped you, please ⭐ **star** the repo and 🍴 **fork** it!

<a href="https://github.com/Nester01-F/KLAUS-XMD/stargazers"><img src="https://img.shields.io/github/stars/Nester01-F/KLAUS-XMD?style=for-the-badge&logo=github&color=ffdd00&label=STAR%20THE%20REPO" alt="Star"/></a>
<a href="https://github.com/Nester01-F/KLAUS-XMD/fork"><img src="https://img.shields.io/badge/FORK%20THE%20REPO-a855f7?style=for-the-badge&logo=git&logoColor=white" alt="Fork"/></a>
<a href="https://github.com/Nester01-F/KLAUS-XMD/issues"><img src="https://img.shields.io/badge/REPORT%20BUG-ff0055?style=for-the-badge&logo=github&logoColor=white" alt="Issues"/></a>

<br/><br/>

<a href="https://star-history.com/#Nester01-F/KLAUS-XMD&Date">
  <img src="https://api.star-history.com/svg?repos=Nester01-F/KLAUS-XMD&type=Date" alt="Star History" width="560"/>
</a>

</div>

<br/>

## ⚠️ Disclaimer

> KLAUS XMD is provided **as-is** for educational purposes and is **not affiliated with or endorsed by WhatsApp or Meta**.
> Do not use it for spam, harassment, or any activity that violates **WhatsApp's Terms of Service**.
> The developer is **not responsible** for misuse or account bans.

<div align="center">

<br/>

<img src="https://readme-typing-svg.demolab.com?font=Russo+One&weight=700&size=22&duration=3000&pause=1000&color=FF00C8&center=true&vCenter=true&width=600&lines=Made+with+%E2%9D%A4%EF%B8%8F+in+Kenya;By+Warrior+Felix;KLAUS+TECH+%7C+2026" alt="Footer"/>

### 🇰🇪 **MADE IN KENYA** 🇰🇪

**By [Warrior Felix](https://github.com/Nester01-F) · KLAUS TECH**

⭐ **Star · Fork · Deploy · Enjoy** ⭐

<img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=12,20,24&height=120&section=footer" width="100%" alt=""/>

</div>
