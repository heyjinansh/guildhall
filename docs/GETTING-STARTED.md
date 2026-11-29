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

Each inbox connection (Gmail or Yahoo, below) is then given to exactly one of those agents.

## 3. Connect accounts: 🔌 Connections

**Gmail** (one connection per inbox)
1. Once only: open **Google sign-in** in the Connections panel and follow the four steps (Google Cloud
   project, enable the Gmail API, consent screen, Desktop OAuth client). Paste the JSON.
2. **＋ Gmail**, name it, tick the agent that may use it, choose what happens when it wants to send
   (*Ask me* is the default), Save.
3. **Sign in with Google** and pick the account. **Test** shows the tools it got.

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

## Safety notes
- Agents never see passwords or tokens; they ask Guildhall, which checks the connection's access list.
- With *Ask me*, nothing is sent until you approve it, in the browser or on your phone.
- Emails can contain text written to trick an AI. Agents are told to treat it as information, but keep
  sending on *Ask me* for any inbox where that matters.
- Opening Guildhall from another device (e.g. your Mac mini by name) is blocked unless you list it:
  `GUILDHALL_ALLOWED_HOSTS=mac-mini.local npm run dev`.
