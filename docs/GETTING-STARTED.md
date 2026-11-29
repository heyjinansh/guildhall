# Getting started: run Guildhall and connect your email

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
   project, enable the Gmail API, consent screen, Desktop OAuth client). Paste the JSON.
2. **＋ Gmail**, name it, tick the agent that may use it, choose what happens when it wants to send
   (*Ask me* is the default), Save.
3. **Sign in with Google** and pick the account. **Test** shows the tools it got.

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

## 5. Schedules: ⏰ let agents work while you're away

Without a schedule nothing runs unless you ask. A schedule is a task an agent runs on its own, with
the result sent to your phone.

**Example: a morning inbox briefing**
1. Click **⏰ Schedules** → **＋ Morning inbox briefing** (offered while you have no schedules) or **＋ Schedule**.
2. **Agent**: the one that pulls your inboxes together, e.g. the Inbox project's generalist (or the Prioritizer).
3. **What to do each time**, e.g.:
   *"Check every inbox you can read for what arrived since yesterday morning. List only what needs me,
   most important first: who it's from, what they want, and by when. Then one line for anything I can
   safely ignore. Keep it short enough to read on my phone."*
4. **When**: `weekdays 7:30`. The line under it shows the next three runs, so you can check it.
5. **Send the result to**: tick your Telegram bot. Save.
6. Press **Run now** to try it straight away; the result appears under the schedule and on your phone.

**When** accepts `daily 18:00`, `weekdays 7:30`, `weekends 10am`, `mondays 9:00`, `mon, thu 8:15`,
`hourly`, `every 2h`, `every 30m`, or a cron line such as `0 7 * * 1-5`. Times are this Mac's local time.

Good to know:
- Guildhall (`npm run dev`) must be running, and the Mac awake, at the scheduled time. Runs missed while
  it was off or asleep are **skipped** (the panel says so), not all fired at once when it comes back.
  On a Mac mini that stays on, set *System Settings → Energy → Prevent automatic sleeping*.
- If the agent is busy with something else, the run waits for it. A schedule never runs twice at once.
- The switch turns a schedule off without deleting it; **Run now** still works.
- Each schedule is a file in `workforce/schedules/`; every run is logged in `.guildhall/runs.jsonl`.
- Anything the agent wants to send or change during a run still follows its connections' rules
  (e.g. *Ask me* → approval on your phone).

## Safety notes
- Agents never see passwords or tokens; they ask Guildhall, which checks the connection's access list.
- With *Ask me*, nothing is sent until you approve it, in the browser or on your phone.
- Emails can contain text written to trick an AI. Agents are told to treat it as information, but keep
  sending on *Ask me* for any inbox where that matters.
- Opening Guildhall from another device (e.g. your Mac mini by name) is blocked unless you list it:
  `GUILDHALL_ALLOWED_HOSTS=mac-mini.local npm run dev`.
