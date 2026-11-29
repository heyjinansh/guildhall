# Getting started: run Guildhall and connect your email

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

## Safety notes
- Agents never see passwords or tokens; they ask Guildhall, which checks the connection's access list.
- With *Ask me*, nothing is sent until you approve it, in the browser or on your phone.
- Emails can contain text written to trick an AI. Agents are told to treat it as information, but keep
  sending on *Ask me* for any inbox where that matters.
- Opening Guildhall from another device (e.g. your Mac mini by name) is blocked unless you list it:
  `GUILDHALL_ALLOWED_HOSTS=mac-mini.local npm run dev`.
