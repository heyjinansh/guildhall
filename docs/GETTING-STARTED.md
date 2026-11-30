# Getting started: run Guildhall and connect your email and Drive

## 1. Run it

You need Node 22.13 or newer, and Claude Code installed and signed in (`claude` in a terminal).

```bash
cd ~/code/lab/guildhall
npm install      # first time, and after pulling changes
npm run dev
```

Open http://localhost:5173 and click **My workforce**. Leave the terminal running; closing it stops
Guildhall (and its Telegram bot). To stop it, press `Ctrl+C` in that terminal.

Everything personal stays on this Mac and out of git: your agents and connections in `workforce/`,
credentials and memory in `.guildhall/`.

## 2. Talk to the Chief of Staff

**My workforce** opens on a chat with the **Chief of Staff**. Tell it what you need in plain words and
it sets things up for you, for example:

- "I need an executive assistant to manage my email and calendar." It hires an **employee**.
- "My EA should run a project to clear my inbox every morning." It creates a **project** owned by the EA.
- "Give my EA a separate helper for each inbox." It hires specialists onto the EA's **team**.
- "Connect my personal Gmail and let only the personal-inbox helper read it." It sets up the account and
  opens the form for you to sign in.

How the left side is organised (switch with **By employee / By project**):
- **Employees** work for you directly (your EA). Each has a **group chat** with you and their team.
  Hand-offs between agents appear there as messages, so you can see who asked whom for what.
- **Projects** are goals with a lead and a team, usually owned by an employee.
- Click any person in a team for a **direct chat** with them; their history is all there.
- In a group chat, messages go to the lead unless you **@mention** someone (e.g. `@triage`).

The right side shows the live **map** (who's busy), the team's **Tasks & data** (tasks, contacts and
notes kept in Guildhall's database) and the selected person's **Profile**. Approval requests show up
in the chats as cards with **Allow / Deny** buttons. Your browser's back and forward buttons work.

Each connection (a Mac view, or a single Gmail or Yahoo inbox, below) is then given only to the agents that need it.

## 3. Connect accounts: 🔌 Connections

**Easiest of all: a Mac Mail & Calendar view (Gmail, Yahoo, iCloud… together).** If your accounts are
already in the Mac's Mail, Calendar and Contacts apps, Guildhall can use them through those apps: no
passwords, tokens or developer setup, and one place to add accounts (System Settings → Internet Accounts).
0. When you first open Guildhall on a Mac, it asks which of Mail, Calendar and Contacts it may use. An app
   you say **No** to is never touched and never asked about again; change your answers in
   **🔌 Connections → Mac apps**. (The answers live in `.guildhall/mac-apps.json`, so a fresh clone asks again.)
1. **＋ Mac Mail & Calendar view**. Guildhall lists the Mail accounts, calendars and contact groups on this Mac.
2. Tick only what this view covers, name it (e.g. *Work view*: work Gmail + Work calendar), tick the agents
   that may use it, Save. Make another view for other agents (e.g. *Family view*: iCloud + Family calendar).
   Agents can't reach an account or calendar outside their view, even by naming it.
3. The first time, macOS asks whether the app Guildhall runs in (Terminal, if you started it with
   `npm run dev` there) may control each app you allowed. Click **OK**. If you clicked *Don't Allow*,
   switch it on in **System Settings → Privacy & Security → Automation**, then press **Test**.

Agents get `search_mail` and `read_mail` (inbox), `list_events` (repeating events included),
`find_contacts`, and, with your approval by default, `draft_mail`, `send_mail` and `create_event`.
Mail and Calendar open in the background when an agent uses them; on a Mac mini that stays on, that's fine.

**Or, per inbox: an app password (Gmail, Yahoo, iCloud, Outlook).** No developer setup, like
signing in to the Mail app. Your provider gives you a one-off password just for Guildhall:
1. Turn on 2-step verification for the account if it isn't already.
2. Make an app password: Gmail at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords),
   Yahoo under *Account security → Generate app password*, iCloud under *Sign-In and Security →
   App-Specific Passwords*.
3. **＋ Email (app password)**, pick the provider, type the address, paste the password, tick the agent
   that may use this inbox, Save. Revoke the app password at your provider any time to cut access off.

Or just tell the Chief of Staff "connect my Gmail for my EA" and it opens this form for you.
The Google sign-in route below gives finer control (read-only tokens) but needs a one-time Google setup.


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

**Yahoo Mail** (one connection per inbox; the same works for iCloud, Outlook and any IMAP mailbox)
1. Yahoo needs an *app password*, not your normal one. Open
   [Yahoo Account security](https://login.yahoo.com/account/security), signed in as that mailbox.
2. Turn on **2-step verification** if it isn't on; Yahoo only offers app passwords with it.
3. Choose **Generate app password** (under *How you sign in*), name it "Guildhall", copy it.
4. In Guildhall: **＋ Yahoo / IMAP**, provider *Yahoo Mail*, your address, paste the app password,
   tick the one agent that may use this inbox, keep *Ask me* for sending, Save.
5. The connection should say *Signed in as … · N unread in Inbox*. **Test** lists its tools:
   `search`, `read_message`, `create_draft`, `send_email`, the same as Gmail's.

If it says Yahoo refused the sign-in, make a new app password and paste it with **Edit**; Guildhall
won't try a refused password again (to avoid Yahoo locking the account), so nothing retries until you do.
For other providers pick *iCloud Mail*, *Outlook / Hotmail* or *Other* (enter the IMAP and SMTP
servers, e.g. `imap.fastmail.com:993` and `smtp.fastmail.com:465`). Microsoft is phasing out app
passwords for Outlook.com, so that preset may be refused.

Agents search with simple words: `unread`, `from:sam`, `subject:invoice`, `since:7` (days),
`before:2026-11-01`, `in:sent`; anything else is searched for in the whole message.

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
