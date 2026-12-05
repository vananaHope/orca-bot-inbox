# Bot Inbox

Every item your [Orca](https://orca.dev) bots wait on you for, in one panel of the right sidebar, instead of one chat per bot. Answer a bot's question from the panel, snooze what can wait, and see the pull requests each item links to.

![Bot Inbox: four bot chats struck through down to One inbox, beside the panel showing a release question with its proposed replies](assets/cover.png)

It reads local bots by default and can also read the bots of the paired Orca servers you pick in the panel, through the `orca` CLI. It keeps reading them while Orca runs, and counts unsnoozed needs-you and in-progress items in the status bar.

## What you get

- **What needs you, first.** The panel opens on how many items need you, at how many bots, and how long the oldest has waited. Items are grouped by status: **Needs you** and **In progress** open, **Waiting**, **Planned** and **Snoozed** folded. Within a group, an item with a deadline comes first, the nearest first, then the oldest. A strip of the bots' mascots filters the list by bot.
- **One row, two lines.** Each row shows the bot's mascot, the item's number and title, the question the bot asked or what it waits on, the bot's name, the age, and one chip: an overdue deadline, then failing checks on a linked pull request, then a deadline, then the pull request's state. A dot marks an item that needs you and that you have not opened yet.
- **Several Orca hosts.** Once Orca has at least one paired server, a row of host chips under the header picks whose items to show: this computer, any of the servers, or several at once. One host always stays selected, and a host that could not be read is marked with why. While a server is selected, each item names its host, and bots of one name on two hosts get one tile each.
- **Open chat first.** Every row offers **Open chat** on hover or keyboard focus, and an unfolded item has it above the question. On local and remote items, pick a suggested reply or type your own, then use **Copy & Open chat** to paste it into the bot’s chat.
- **Answer from the panel.** An unfolded local item shows the decision first: each question the bot asks, its proposed replies with the recommended one marked, a field for your own answer, and **Send answer**, which posts the answer to the bot in the item's chat. It is a chat message, not an approval recorded in Orca: give an official owner approval (push, PR, merge) through **Open chat** or the Orca item. With a configured action webhook, **Send answer** delivers to the bot automation on either host. A matching local detail read from the last 15 seconds saves a second CLI lookup on the handoff path. The row and detail show delivery as soon as the send completes. The explanation, the description and the history follow, folded when long.
- **Triage from the row.** On hover or keyboard focus, a row that needs you also offers the recommended reply in one press when a local or webhook-enabled remote bot asks a single question, with four seconds to undo, and a clock that snoozes it until tomorrow.
- **Counts and search.** Tiles on top count **Needs you**, **In progress**, **Waiting**, **Planned** and items closed today (by their closing time: one Orca gives no closing time for is left out, and the count shows a `+`); a press shows only that status. The search field (`/`) filters open items by title, question, bot and host as you type, and by the description a row carries or a detail you already opened, while the item is unchanged since; it marks each match and says when nothing matches. Closed items are read only when you ask, for the hosts selected then: a press on the closed tile or the **Closed** section loads a page, and **Search closed items too** asks Orca for the ones matching their title or closing note, a page at a time (searches up to 512 bytes). A search also looks through every closed item already read for the selected hosts, whichever search read it.
- **The detail at once.** An item whose list row already carries its description or question unfolds with them at once; the history and any comment that explains it follow from `orca bot item show`, which always runs once they are on screen. A row whose bot or host could not be read this time shows no preview. Until it answers, **Send answer** waits: an answer is always checked against the item as read right before sending.
- **Act from the panel.** With a bot's action webhook, an unfolded item offers **Comment**, **Done** and **Cancel** (done and cancel ask for a second press), and a closed item **Comment** and **Reopen**. The row says what is sending, what Orca is still confirming, and when a delivery's outcome is unknown; such an action or answer is never sent again on its own, and sending it again takes a press that says the chat was checked.
- **Set up action webhooks in the panel.** The webhook button in the header, or **Set up the webhook** under an item whose bot has none, opens a card that lists each bot's webhook state per host. Step 1 copies the command that creates the bot's automation (bash/zsh or PowerShell 7). Step 2 saves the URL it gives in a masked field, or replaces or removes a saved one. A save folds the card and turns that bot's actions on at once; the URL is cleared from the field and never shown again.
- **Workers and history.** A row shows how many workers run on the item and the first one's name. The history folds runs of status changes and of one side's events into one line you can unfold.
- **Folding.** Settings choose which status groups start open, whether the closed section starts folded, and after how many idle days rows fold under **Older**. What you unfold yourself stays unfolded across refreshes.
- **Snooze.** Set an item aside until tomorrow, next Monday or a week out, each at 9 AM. It leaves its group and the count, and comes back on its day with a notification.
- **Status bar and notifications.** A status bar item shows unsnoozed needs-you and active counts, amber when something needs you, and opens the panel. A desktop notification names each item that newly needs you.
- **Keyboard.** `J` and `K` move between items, `Enter` offers the recommended reply for local or webhook-enabled remote items and unfolds read-only remote items, the arrows unfold and fold, `R` snoozes until tomorrow, `C` opens the bot's chat, `?` lists the shortcuts.
- **Linked pull requests.** The pull requests a bot linked to an item show with the state Orca last checked (checks failing, running or passed, draft, merged), each opening on GitHub.
- **English, French or Korean.** The **Language** setting (Settings, Plugins, Bot Inbox) follows the system language by default. Korean (`ko`) is selected automatically on Korean systems. Deadlines are read in English and French, whatever the panel speaks.

![An unfolded item: the bot's question, three proposed replies with the recommended one marked, Send answer, Open chat and Snooze](assets/screenshot-answer.png)

## Install

Needs Orca 1.4.248 or newer, with at least one bot.

In Orca, open Settings, then Plugins, search for **Bot Inbox** and install it. Or from a terminal:

```sh
orca plugin install ablause/orca-bot-inbox
```

Orca shows what the plugin may do and asks you to approve it. The panel appears as **Bot Inbox** in the right sidebar.

## What it is allowed to do

The plugin runs its own code on your machine, as you, which Orca marks as **Full access**: its worker is a Node process so it can run the `orca` CLI and read the bots' mascots from disk. Here is what that code does with it.

- **Your bots.** No plugin API lists bot items, so the worker runs `orca bot list` and `orca bot item list` for each bot, and `orca bot item show` when you unfold an item. The worker discovers paired servers with `orca environment list`. Pressing a host chip saves the environment IDs to poll (`hosts.select`). The paginated `items.closed` request loads closed summaries on demand. Counts reflect the cached history and `closedCountsComplete` indicates coverage.
- **Your actions.** Each host and bot can have its own action webhook. The worker sends explicit panel actions to that endpoint over HTTPS (HTTP is available for loopback development). Bot Inbox keeps the URL in Orca's encrypted secret storage and shows the endpoint origin in settings metadata. Run a remote bot's setup command on that bot's machine. Request `webhook.setupCommand` for the bot. Use `setupCommand` in bash or zsh, or `setupCommandPwsh` in PowerShell 7 (pwsh). From Windows PowerShell 5.1 or cmd, open pwsh or Git Bash first. Without a webhook, local answers use the existing chat handoff and remote answers use **Copy & Open chat**.
- **Orca.** For a remote item, **Open chat** finds the bot home in `orca worktree ps --since 30d`. `workspace:write` shows a bot's workspace when you press **Open chat**; `agent:read` to read the bots again when an agent's status settles; `notifications:show` for what newly needs you; `settings:own` for the language and polling interval.
- **Storage.** It keeps the selected hosts, snoozes, answer receipts and seen items in its own storage (`storage:own`). Local entries use the item number and remote entries use `hostId:number`.

Orca handles connections to paired servers. A configured bot automation handles action requests and updates its own items. The plugin keeps no analytics.

## Limits

- Tested on macOS. The mascots are read from the Orca app's own assets; a bot whose mascot cannot be found gets its initials.
- The bots are read every 30 seconds by default (configurable from 5 to 300 seconds) and once an agent's status settles, so a change made elsewhere can take that long to show.
- The local handoff fallback delivers a message in the item’s chat. Webhook actions run through the configured automation. An item stays in **Needs you** until Orca records a change.
- For `done`, `cancel`, `comment` and `reopen`, the worker reads the current item, checks that its state allows the action and sends its current version as `expected_version`. These actions ignore the caller’s `expectedVersion`, so a change since the panel was opened can still be acted on. The automation checks the transmitted version before applying the action.
- Remote bots show initials. Direct panel delivery requires an action webhook for that host and bot.
- A bot with more than 500 open items is cut at 500, and the panel says so.
- Orca manifests cannot be localised, so the panel's title and command stay in English.

## Develop

```sh
npm install
scripts/orca-types.sh .
npm run check
npm test
orca plugin dev watch .
```

`npm install` writes no symlinks (see `.npmrc`): Orca refuses a plugin folder that holds one, and `orca plugin dev watch .` loads this folder as it is.

## License

[MIT](LICENSE). The bundled Preact, htm and Lucide icons keep their own licenses, in `src/vendor`.
