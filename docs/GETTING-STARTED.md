# Getting started: run Guildhall and connect your email and Drive

## 1. Run it

You need Node 20 or newer, and Claude Code installed and signed in (`claude` in a terminal).

```bash
cd ~/code/lab/guildhall
npm install      # first time, and after pulling changes
npm run dev
```

Open http://localhost:5173 and click **My workforce**. Leave the terminal running; closing it stops
Guildhall (and its Telegram bot). To stop it, press `Ctrl+C` in that terminal.

Everything personal stays on this Mac and out of git: your agents and connections in `workforce/`,
credentials and memory in `.guildhall/`.

## 2. Make your agents

Click **＋ Create** (or follow the setup wizard). A layout that keeps access tight:

- A **specialist** called e.g. *Email assistant*: the template for how email work is done.
- A project, e.g. **Inbox**, whose team hires one copy of it per inbox, each with its own id
  (`as: personal-gmail`, `as: work-gmail`, `as: yahoo`), plus a *Prioritizer* that decides what you see first.
- The project's generalist pulls their reports together into one briefing.

Each connection (below) is then given to exactly one of those agents.

## 3. Connect accounts: 🔌 Connections

**Gmail** (one connection per inbox)
1. Once only: open **Google sign-in** in the Connections panel and follow the four steps (Google Cloud
   project, enable the Gmail API (and the Drive API if you'll connect Drive), consent screen, Desktop
   OAuth client). Paste the JSON.
2. **＋ Gmail**, name it, tick the agent that may use it, choose what happens when it wants to send
   (*Ask me* is the default), Save.
3. **Sign in with Google** and pick the account. **Test** shows the tools it got.

**Google Drive** (one connection per Google account)
1. Uses the same Google sign-in as Gmail. If you set that up before adding Drive, also
   [enable the Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com)
   in the same Google Cloud project.
2. **＋ Google Drive**, name it, tick the agent that may use it, Save, then **Sign in with Google**.
3. Agents can `search`, `read_file` (Docs and Slides as text, Sheets as CSV of the first sheet,
   plain-text files; long files are cut short; PDFs and images can't be read) and `list_folder`.
4. With writing on, they can also `create_doc`: a new Google Doc with a title and text. Guildhall only
   asks Google for access to files it creates, so agents can never edit, share or delete your existing
   files. Turning writing on later means signing in again.

**Telegram: how results and approvals reach your phone**
1. In Telegram, message **@BotFather**, send `/newbot`, copy the token.
2. **＋ Telegram bot**, paste the token, choose which agent answers messages (e.g. the Inbox generalist), Save.
3. Message your new bot from your phone. It says it's private; approve yourself in **🔔 Approvals**.
4. From then on: chat with that agent, and anything an agent wants to send arrives with
   **Allow once / Always / Deny** buttons.

**Your own plugins**: **＋ Plugin (MCP server)**. Point it at any MCP server you've built or installed,
add its secrets (stored by Guildhall, never shown to agents), and tick the agents that may use it.

## 4. Use it

Select an agent on the map and give it a task, or message your Telegram bot, e.g.
*"What came in today that needs me? Most important first."*

## Safety notes
- Agents never see passwords or tokens; they ask Guildhall, which checks the connection's access list.
- With *Ask me*, nothing is sent until you approve it, in the browser or on your phone.
- Emails can contain text written to trick an AI. Agents are told to treat it as information, but keep
  sending on *Ask me* for any inbox where that matters.
- Opening Guildhall from another device (e.g. your Mac mini by name) is blocked unless you list it:
  `GUILDHALL_ALLOWED_HOSTS=mac-mini.local npm run dev`.
