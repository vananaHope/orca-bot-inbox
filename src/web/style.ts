// Orca's own sidebar look (its theme tokens, 12 px text, 11 and 10 px metadata, rounded mascot
// tiles as in its Bots list) with Linear's inbox rows: status ring, number and title, the ask in
// grey, the age at the right. Fallbacks only show before Orca's tokens arrive.
export const STYLES = `
:root {
  --surface: var(--orca-card, #171717);
  --fg: var(--orca-card-foreground, var(--orca-foreground, #f0f0f0));
  --muted-fg: var(--orca-muted-foreground, #acacac);
  --muted: var(--orca-muted, #262626);
  --hover: color-mix(in srgb, var(--orca-accent, #404040) 55%, transparent);
  --border: var(--orca-border, #ffffff12);
  --input: var(--orca-input, #ffffff26);
  --ring: var(--orca-ring, #a1a1a1);
  --destructive: var(--orca-destructive, #ff6568);
  --needs: #f59e0b;
  --progress: #eab308;
  --waiting: #8b93a7;
  --success: #22c55e;
  --fresh: #60a5fa;
  --hover-solid: color-mix(in srgb, var(--orca-accent, #404040) 55%, var(--surface));
  color-scheme: dark;
}
:root.light { --needs: #d97706; --progress: #ca8a04; --waiting: #6b7280; --success: #16a34a; --fresh: #2563eb; color-scheme: light; }
* { box-sizing: border-box; }
::-webkit-scrollbar { width: 10px; }
::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--muted-fg) 30%, transparent); border: 3px solid transparent; border-radius: 999px; background-clip: padding-box; }
html, body { margin: 0; background: var(--surface); color: var(--fg); }
body { font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
button, select { font: inherit; color: inherit; }
.icon { flex: none; display: block; }
.muted { color: var(--muted-fg); }
.tabular { font-variant-numeric: tabular-nums; }
.clamp1, .clamp2 { display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.clamp1 { -webkit-line-clamp: 1; }
.clamp2 { -webkit-line-clamp: 2; }

main { padding: 10px 8px 16px; display: flex; flex-direction: column; gap: 12px; }
.header { display: flex; align-items: flex-start; gap: 8px; padding: 0 4px; }
.headline { margin: 0; font-size: 13px; font-weight: 600; line-height: 1.35; }
.since { margin: 1px 0 0; font-size: 11px; color: var(--muted-fg); }
.icon-button { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border: 0; border-radius: 6px; background: transparent; color: var(--muted-fg); cursor: pointer; }
.icon-button:hover { background: var(--hover); color: var(--fg); }
.icon-button:disabled { opacity: .5; cursor: default; }
.icon-button:focus-visible, .bot:focus-visible, .item:focus-visible, .group-head:focus-visible, .more:focus-visible, select:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spin { animation: none; } }

/* the bot strip: one tile per bot, as Orca's Bots list draws them, with what waits on you */
.bots { display: flex; flex-wrap: wrap; gap: 4px; padding: 2px 2px 0; }
.bot { position: relative; flex: none; display: grid; place-items: center; width: 34px; height: 34px; padding: 0; border: 0; border-radius: 9px; background: transparent; cursor: pointer; }
.bot:hover { background: var(--hover); }
.bot[aria-pressed="true"] { background: var(--hover); box-shadow: inset 0 0 0 1.5px var(--fg); }
.bot.all { color: var(--muted-fg); font-size: 11px; font-weight: 600; width: auto; padding: 0 9px; }
.bot.all[aria-pressed="true"] { color: var(--fg); }
.bot .count { position: absolute; top: -2px; right: -3px; min-width: 15px; height: 15px; padding: 0 4px; border-radius: 999px; background: var(--needs); color: #1c1200; font-size: 9.5px; font-weight: 700; line-height: 15px; text-align: center; box-shadow: 0 0 0 2px var(--surface); }
.avatar { flex: none; display: block; border-radius: 7px; object-fit: cover; background: var(--muted); }
.avatar.fallback { display: grid; place-items: center; color: var(--muted-fg); font-size: 11px; font-weight: 600; }
.avatar.fallback.remote { box-shadow: inset 0 0 0 1px var(--input); }
/* bots of one name on two hosts: the tile widens to say which */
.bot.shared { display: flex; align-items: center; gap: 5px; width: auto; max-width: 132px; padding: 0 8px 0 4px; }
.bot-host { color: var(--muted-fg); font-size: 11px; }
.bot.shared[aria-pressed="true"] .bot-host { color: var(--fg); }

/* the host strip: which Orca hosts the panel reads, once a remote server is paired */
.hosts { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 0 2px; }
.host { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: min(100%, 180px); height: 26px; padding: 0 9px; border: 1px solid var(--border); border-radius: 999px; background: none; color: var(--muted-fg); font-size: 11px; font-weight: 500; cursor: pointer; }
.host:hover { background: var(--hover); color: var(--fg); }
.host[aria-pressed="true"] { border-color: var(--input); background: var(--hover); color: var(--fg); }
.host[aria-disabled="true"] { cursor: default; }
.host:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.host.reading { border-style: dashed; }
.host.failed { border-color: color-mix(in srgb, var(--destructive) 45%, transparent); }
.host-flag { flex: none; width: 13px; height: 13px; border-radius: 50%; background: var(--needs); color: #1c1200; font-size: 9.5px; font-weight: 700; line-height: 13px; text-align: center; }
.host.failed .host-flag { background: var(--destructive); color: #fff; }
.hosts-note { display: inline-flex; align-items: center; gap: 5px; padding: 0 4px; color: var(--muted-fg); font-size: 11px; }
.host-badge { flex: 0 1 auto; max-width: 110px; padding: 0 5px; border: 1px solid var(--border); border-radius: 4px; background: var(--muted); color: var(--muted-fg); font-size: 10px; font-weight: 500; line-height: 15px; }
.read-only { flex: none; color: var(--muted-fg); font-size: 10px; font-weight: 500; line-height: 15px; padding: 0 5px; border: 1px dashed var(--input); border-radius: 4px; }

.hint { margin-left: auto; font-size: 10.5px; color: var(--muted-fg); text-align: right; }

.headline, .who, .notice, .note { overflow-wrap: anywhere; }
.notice { margin: 0 4px; padding: 8px 10px; border-radius: 6px; border: 1px solid var(--border); background: var(--muted); font-size: 11px; }
.notice.danger { border-color: color-mix(in srgb, var(--destructive) 45%, transparent); }
.notice strong { display: block; margin-bottom: 2px; }

/* a group: Linear's section header, with a status ring, a label and a count */
.group { display: flex; flex-direction: column; }
.group-head { display: flex; align-items: center; gap: 7px; width: 100%; padding: 6px 6px; border: 0; border-radius: 6px; background: transparent; text-align: left; cursor: pointer; }
.group-head:hover { background: var(--hover); }
.group-head .chevron { color: var(--muted-fg); transition: transform .12s; }
.group-head[aria-expanded="true"] .chevron { transform: rotate(90deg); }
.group-label { font-size: 12px; font-weight: 600; }
.group-count { color: var(--muted-fg); font-size: 11px; }
.rows { list-style: none; margin: 2px 0 0; padding: 0; display: flex; flex-direction: column; gap: 1px; }

/* a row: mascot tile, then number, title and ask, then age and deadline */
.item { display: grid; grid-template-columns: 28px minmax(0, 1fr) minmax(62px, max-content); gap: 10px; width: 100%; padding: 8px 6px; border: 0; border-radius: 7px; background: transparent; text-align: left; cursor: pointer; }
.item:hover { background: var(--hover); }
.item.copied { background: color-mix(in srgb, var(--success) 14%, transparent); }
.item .text, .item .title:not(.clamp1), .item .ask:not(.clamp1) { display: block; }
.item .title { margin: 0; font-size: 12.5px; font-weight: 500; line-height: 1.35; overflow-wrap: anywhere; }
.item .number { color: var(--muted-fg); font-weight: 400; margin-right: 5px; }
.item .ask { margin: 2px 0 0; font-size: 11.5px; color: var(--muted-fg); line-height: 1.4; }
.item .meta { display: flex; align-items: center; gap: 6px; min-width: 0; margin: 2px 0 0; }
.item .meta .ask { flex: 1 1 0; min-width: 0; margin: 0; }
.item .meta .host-badge { max-width: 45%; }
.item .by { color: var(--fg); opacity: .8; }
.item .side { display: flex; flex-direction: column; align-items: flex-end; gap: 5px; padding-top: 1px; }
.item .age { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; color: var(--muted-fg); white-space: nowrap; }
.chip { display: inline-flex; align-items: center; height: 17px; padding: 0 6px; border-radius: 999px; border: 1px solid var(--border); background: var(--muted); color: var(--fg); font-size: 11px; font-weight: 500; white-space: nowrap; }
.chip.overdue { border-color: transparent; background: color-mix(in srgb, var(--destructive) 22%, transparent); color: var(--destructive); }
.chip.danger { border-color: transparent; background: color-mix(in srgb, var(--destructive) 22%, transparent); color: var(--destructive); }
.chip.success { border-color: transparent; background: color-mix(in srgb, var(--success) 18%, transparent); color: var(--fg); }
.chip.muted { background: none; color: var(--muted-fg); }
.more { margin: 2px 0 0 44px; font-weight: 500; padding: 4px 6px; border: 0; border-radius: 6px; background: transparent; color: var(--muted-fg); font-size: 11px; text-align: left; cursor: pointer; align-self: flex-start; }
.more:hover { background: var(--hover); color: var(--fg); }

.empty { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 36px 16px; text-align: center; }
.empty strong { font-size: 13px; }
.skeleton { height: 46px; margin: 0 4px; border-radius: 7px; background: linear-gradient(90deg, var(--muted), color-mix(in srgb, var(--muted) 60%, transparent), var(--muted)); background-size: 200% 100%; animation: shimmer 1.4s linear infinite; }
@keyframes shimmer { to { background-position: -200% 0; } }
@media (prefers-reduced-motion: reduce) { .skeleton { animation: none; } }
/* an unfolded item: what is asked first, then why, then the folded description and history */
li.expanded { border-radius: 8px; background: color-mix(in srgb, var(--muted) 55%, transparent); }
li.expanded .item:hover { background: transparent; }
li.expanded .item .title { font-size: 13px; font-weight: 600; }
.detail { display: flex; flex-direction: column; gap: 10px; max-width: calc(62ch + 54px); padding: 0 10px 12px 44px; }
.decision { display: flex; flex-direction: column; gap: 10px; }
.who { margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 3px 6px; font-size: 11px; color: var(--muted-fg); }
.who strong { color: var(--fg); font-weight: 600; }
.dot { width: 6px; height: 6px; border-radius: 50%; background: var(--waiting); flex: none; }
.dot.needs_you { background: var(--needs); }
.dot.in_progress { background: var(--progress); }
.ask-block { display: flex; flex-direction: column; gap: 8px; padding: 11px 12px 10px; border: 1px solid var(--border); border-radius: 8px; background: color-mix(in srgb, #000 32%, var(--surface)); }
.q { margin: 0; font-size: 14.5px; font-weight: 600; line-height: 1.35; letter-spacing: -.005em; overflow-wrap: anywhere; }
.q.waits { font-size: 13px; font-weight: 500; }
.q-n { color: var(--muted-fg); font-weight: 500; margin-right: 5px; }
.replies { display: flex; flex-direction: column; gap: 1px; margin: 0; padding: 0; list-style: none; }
.replies li { display: grid; grid-template-columns: 18px auto 1fr; align-items: baseline; column-gap: 8px; padding: 2px 0; font-size: 12.5px; }
.replies span { min-width: 0; overflow-wrap: anywhere; }
.replies .k { color: var(--muted-fg); font-size: 11px; }
.replies li.recommended { font-weight: 600; }
.replies li:has(.reply) { display: block; padding: 0; }
.reply { display: grid; grid-template-columns: 18px auto 1fr; align-items: baseline; column-gap: 8px; width: calc(100% + 12px); margin: 0 -6px; padding: 4px 6px; border: 1px solid transparent; border-radius: 6px; background: none; text-align: left; font-size: 12.5px; font-weight: inherit; cursor: pointer; }
.reply:hover { background: var(--hover); }
.reply.chosen { border-color: var(--input); background: var(--hover); }
.reply:focus-visible, .own:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.own { width: 100%; height: 28px; padding: 0 9px; border: 1px solid var(--input); border-radius: 6px; background: transparent; color: var(--fg); font: inherit; font-size: 12px; }
.own::placeholder { color: var(--muted-fg); }
.sent { display: flex; align-items: center; gap: 6px; margin: 0; font-size: 12px; color: var(--success); }
.replies .tag { color: var(--needs); font-size: 11px; font-weight: 500; }

.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.free { margin: 0; font-size: 11px; }
.small { margin: 0; font-size: 11px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.actions { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 2px; }
.open-chat { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; height: 28px; padding: 0 12px; border: 0; border-radius: 6px; background: var(--orca-primary, #ededed); color: var(--orca-primary-foreground, #171717); font-size: 12px; font-weight: 600; cursor: pointer; }
.open-chat:hover { opacity: .9; }
.open-chat[aria-busy="true"] { opacity: .6; cursor: default; }
/* sending into the chat is the second choice: outlined, under the answer, with what it does not do */
.submit { display: flex; flex-direction: column; align-items: flex-start; gap: 5px; }
.send-answer { display: inline-flex; align-items: center; max-width: 100%; height: 28px; padding: 0 12px; border: 1px solid var(--input); border-radius: 6px; background: none; color: var(--fg); font-size: 12px; font-weight: 500; cursor: pointer; }
.send-answer:hover { background: var(--hover); }
.send-answer:disabled { opacity: .45; cursor: default; background: none; }
.remote-note { padding: 7px 9px; border: 1px dashed var(--input); border-radius: 6px; color: var(--muted-fg); }
.row-note { padding: 0 6px 8px 44px; }
.quiet { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 8px; border: 0; border-radius: 6px; background: none; color: var(--muted-fg); font-size: 11.5px; cursor: pointer; }
.quiet:hover { background: var(--hover); color: var(--fg); }
.quiet.static { cursor: default; }
.quiet.static:hover { background: none; color: var(--muted-fg); }
/* the menu hangs from the whole action row, so a narrow sidebar never cuts it */
.menu-anchor { display: inline-flex; }
.menu { position: absolute; z-index: 5; top: calc(100% + 2px); left: 0; display: flex; flex-direction: column; min-width: min(210px, 100%); max-width: 100%; padding: 4px; border: 1px solid var(--border); border-radius: 8px; background: var(--muted); box-shadow: 0 8px 24px rgba(0,0,0,.35); }
.menu button { display: flex; justify-content: space-between; gap: 12px; padding: 6px 8px; border: 0; border-radius: 5px; background: none; text-align: left; font-size: 12px; cursor: pointer; }
.menu button:hover, .menu button:focus-visible { background: var(--hover); outline: none; }
.open-chat:focus-visible, .send-answer:focus-visible, .quiet:focus-visible, .link:focus-visible, .fold-head:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.explanation { display: flex; flex-direction: column; gap: 3px; }
.clamp3 { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.clamp3 .md > * { display: inline; margin: 0; }
.clamp3 .md > * + *::before { content: " "; }
.link { align-self: flex-start; padding: 4px 0; border: 0; background: none; color: var(--muted-fg); font-size: 11px; font-weight: 500; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
.link:hover { color: var(--fg); }

/* Markdown at a reading measure: short lines, real lists, code set apart */
.md { max-width: 62ch; font-size: 12px; line-height: 1.55; color: var(--fg); overflow-wrap: anywhere; }
.explanation .md { color: var(--muted-fg); }
.explanation.news .md { color: var(--fg); }
li.expanded .item:focus-visible { outline-offset: -2px; border-radius: 8px 8px 0 0; }
.md > * { margin: 0 0 7px; }
.md > *:last-child { margin-bottom: 0; }
.md-h { font-weight: 600; margin-top: 10px; }
.md-h1, .md-h2 { font-size: 12.5px; }
.md-h3 { font-size: 12px; color: var(--muted-fg); text-transform: none; }
.md ul, .md ol { padding-left: 18px; }
.md li { margin: 2px 0; }
.md li::marker { color: var(--muted-fg); }
.md code { padding: 0 4px; border-radius: 4px; background: var(--muted); font: 11px "SF Mono", SFMono-Regular, ui-monospace, Menlo, monospace; }
.md pre { margin: 0 0 7px; padding: 8px 10px; border-radius: 6px; background: var(--muted); white-space: pre-wrap; overflow-wrap: anywhere; }
.md pre code { padding: 0; background: none; }
.md hr { border: 0; border-top: 1px solid var(--border); margin: 10px 0; }
.md blockquote { margin-left: 0; padding-left: 10px; border-left: 2px solid var(--border); color: var(--muted-fg); }

.fold { border-top: 1px solid var(--border); padding-top: 6px; }
.fold-head { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 28px; padding: 4px 6px; margin: 0 -6px; border-radius: 6px; border: 0; background: none; text-align: left; cursor: pointer; font-size: 11.5px; }
.fold-head:hover { background: var(--hover); }
.fold-head .chevron { color: var(--muted-fg); transition: transform .12s; }
.fold-head[aria-expanded="true"] .chevron { transform: rotate(90deg); }
.fold-label { font-weight: 600; }
.fold-body { display: flex; flex-direction: column; gap: 6px; padding: 6px 0 2px 17px; }
.events { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; }
.events li { display: grid; grid-template-columns: 46px minmax(0, 1fr); gap: 6px; }
.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.note { margin: 0; font-size: 11px; }
.note.error { color: var(--destructive); }
.skeleton.small { height: 34px; margin: 0; }
.fresh { display: inline-block; width: 7px; height: 7px; margin-right: 6px; border-radius: 50%; background: var(--fresh); vertical-align: 1px; }
.fresh-count { color: var(--fresh); font-weight: 600; }
.rows > li { position: relative; }
li.acts { border-radius: 8px; }
/* three actions need a little more than the age does */
li.three .item { grid-template-columns: 28px minmax(0, 1fr) minmax(76px, max-content); }
li.three .quickbar { width: 76px; }
/* hover actions sit over the end of the row, as in Gmail or Linear: the row never changes height */
/* hover actions take the trailing column's place, never the title's: the title always stops before it (Primer's trailing actions) */
.quickbar { position: absolute; top: 6px; right: 6px; width: 62px; display: flex; justify-content: flex-end; align-items: center; gap: 2px; background: var(--hover-solid); opacity: 0; pointer-events: none; }
li.acts:hover .quickbar, li.acts:focus-within .quickbar, li.acts.selected .quickbar, .quickbar.active { opacity: 1; pointer-events: auto; }
li.acts:hover .item, li.acts:focus-within .item, li.acts.selected .item { background: var(--hover-solid); }
li.selected { box-shadow: inset 2px 0 0 var(--fresh); }
.icon-button.small { width: 24px; height: 24px; }
.icon-button.chat { background: var(--orca-primary, #ededed); color: var(--orca-primary-foreground, #171717); }
.icon-button.chat:hover { background: var(--orca-primary, #ededed); color: var(--orca-primary-foreground, #171717); opacity: .9; }
.icon-button.send { position: relative; color: var(--fg); }
/* the reply the check sends, said before the press: shown at once, unlike the browser's own tooltip */
.icon-button.send::after { content: attr(data-tip); position: absolute; right: 0; bottom: calc(100% + 6px); z-index: 6; width: max-content; max-width: min(260px, 78vw); padding: 4px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--muted); color: var(--fg); font-size: 11.5px; font-weight: 500; text-align: left; overflow-wrap: anywhere; box-shadow: 0 4px 14px rgba(0,0,0,.3); opacity: 0; pointer-events: none; transition: opacity .08s; }
.icon-button.send:hover::after, .icon-button.send:focus-visible::after, li.selected .icon-button.send::after { opacity: 1; }
.icon-button.undo { width: auto; padding: 0 4px; font-size: 11px; color: var(--fg); }
.quickbar .quick-note { padding: 0 4px; }
.announce { margin: -6px 0 0; padding: 0 4px; min-height: 0; font-size: 11px; color: var(--success); }
.announce:empty { display: none; }
@media (prefers-reduced-motion: reduce) { .quickbar { transition-duration: 0s; } }
.go { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 9px; border: 0; border-radius: 6px; background: var(--orca-primary, #ededed); color: var(--orca-primary-foreground, #171717); font-size: 11.5px; font-weight: 600; cursor: pointer; }
.go-tag { font-weight: 500; opacity: .65; font-size: 10.5px; }
.lnk { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 8px; border: 0; border-radius: 6px; background: none; color: var(--muted-fg); font-size: 11.5px; cursor: pointer; }
.lnk:hover { background: var(--muted); color: var(--fg); }
.go:focus-visible, .lnk:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
kbd { font: 10px ui-monospace, SFMono-Regular, Menlo, monospace; padding: 0 4px; border: 1px solid var(--border); border-radius: 3px; color: inherit; opacity: .6; }
.quick-note { display: inline-flex; align-items: center; gap: 5px; padding: 0 4px; font-size: 11.5px; color: var(--muted-fg); }
.quick-note.sent { color: var(--success); }
.quick-note.error { color: var(--destructive); }
.keys { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: -4px 4px 0; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--muted); font-size: 11.5px; }
.keys dt { white-space: nowrap; }
.keys dd { margin: 0; color: var(--muted-fg); }
.prs { display: flex; flex-direction: column; gap: 2px; max-width: calc(62ch + 12px); margin: 0 -6px; font-size: 12px; }
.pr { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; align-items: center; gap: 8px; width: 100%; padding: 5px 6px; border: 0; border-radius: 6px; background: none; color: var(--fg); font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
.pr:hover { background: var(--muted); }
.pr:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.pr .muted { font-size: 11px; }
.copy-chat { max-width: 100%; padding: 5px 10px; border: 1px solid var(--input); border-radius: 6px; background: none; color: var(--fg); font: inherit; cursor: pointer; }
.copy-chat, .note, .sent, .reply { overflow-wrap: anywhere; }
.send-answer { min-height: 28px; height: auto; }
.send-answer .truncate { white-space: normal; overflow-wrap: anywhere; }
/* KPI tiles: one count per status, pressed to show only it */
.kpis { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 4px; padding: 0 4px; }
.kpi { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; min-width: 0; padding: 6px 7px; border: 1px solid var(--border); border-radius: 7px; background: var(--muted); color: var(--fg); text-align: left; cursor: pointer; }
.kpi:hover { background: var(--hover-solid); }
.kpi[aria-pressed="true"] { border-color: var(--fg); box-shadow: inset 0 0 0 1px var(--fg); }
.kpi:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.kpi-count { font-size: 15px; font-weight: 650; line-height: 1.15; }
.kpi-label { max-width: 100%; overflow: hidden; color: var(--muted-fg); font-size: 10px; line-height: 1.3; white-space: nowrap; text-overflow: ellipsis; }
.kpi.needs_you .kpi-count { color: var(--needs); }
.kpi.in_progress .kpi-count { color: var(--progress); }
.kpi.closedToday .kpi-count { color: var(--success); }
@media (max-width: 300px) { .kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); } }

/* search */
.search { position: relative; display: flex; align-items: center; padding: 0 4px; }
.search-input { width: 100%; height: 28px; padding: 0 28px 0 9px; border: 1px solid var(--input); border-radius: 6px; background: transparent; color: var(--fg); font: inherit; font-size: 12px; }
.search-input::placeholder { color: var(--muted-fg); }
.search-input:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.search-input::-webkit-search-cancel-button { display: none; }
.search-clear { position: absolute; right: 6px; font-size: 14px; }
.search-summary { margin: -6px 8px 0; font-size: 11px; display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.search-summary .link, .search-empty .link { align-self: center; padding: 0; }
mark { border-radius: 2px; padding: 0 1px; background: color-mix(in srgb, var(--needs) 38%, transparent); color: inherit; }

/* choice cards: each reply a card, the recommended one outlined */
.replies.cards { display: grid; grid-template-columns: 1fr; gap: 5px; }
.replies.cards li.card { display: block; padding: 0; }
.replies.cards li.card:not(:has(.reply)) { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; align-items: baseline; column-gap: 8px; padding: 7px 9px; border: 1px solid var(--border); border-radius: 8px; background: var(--muted); }
.replies.cards li.card:not(:has(.reply)) > * { display: inline; }
.replies.cards .reply { grid-template-columns: 18px minmax(0, 1fr) auto; width: 100%; margin: 0; padding: 7px 9px; border: 1px solid var(--border); border-radius: 8px; background: var(--muted); }
.replies.cards .reply:hover { background: var(--hover-solid); border-color: var(--input); }
.replies.cards li.recommended .reply, .replies.cards li.recommended:not(:has(.reply)) { border-color: color-mix(in srgb, var(--needs) 60%, transparent); }
.replies.cards .reply.chosen { border-color: var(--fg); box-shadow: inset 0 0 0 1px var(--fg); background: var(--hover-solid); }
.replies.cards .tag { padding: 0 6px; border-radius: 999px; background: color-mix(in srgb, var(--needs) 20%, transparent); line-height: 16px; white-space: nowrap; }
.replies.cards .label { font-weight: 500; }

/* live workers and the latest action on a row */
.worker-chip { flex: none; display: inline-flex; align-items: center; gap: 4px; max-width: 55%; height: 16px; padding: 0 6px; border-radius: 999px; background: color-mix(in srgb, var(--progress) 16%, transparent); color: var(--fg); font-size: 10.5px; font-weight: 500; white-space: nowrap; }
.worker-chip .agent { max-width: 110px; color: var(--muted-fg); font-weight: 400; }
.pulse { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--progress); animation: pulse 2s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .pulse { animation: none; } }
.chip.pending-chip { flex: none; height: 16px; font-size: 10.5px; color: var(--muted-fg); }

/* the action bar under an unfolded item */
.action-area { display: flex; flex-direction: column; gap: 6px; }
.action-bar { display: flex; flex-wrap: wrap; gap: 4px; }
.act { height: 24px; padding: 0 9px; border: 1px solid var(--input); border-radius: 6px; background: none; color: var(--fg); font-size: 11.5px; cursor: pointer; }
.act:hover { background: var(--hover); }
.act:disabled { opacity: .45; cursor: default; background: none; }
.act[aria-pressed="true"] { background: var(--hover); border-color: var(--fg); }
.act.primary { background: var(--orca-primary, #ededed); border-color: transparent; color: var(--orca-primary-foreground, #171717); font-weight: 600; }
.act.primary:disabled { background: var(--muted); color: var(--muted-fg); }
.act:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.action-form { display: flex; flex-direction: column; gap: 5px; }
.action-buttons { display: flex; gap: 4px; }
.note.warn { color: var(--needs); }

/* the history: folded runs, the three states of a history not shown */
.events li.run .run-head { padding: 0; text-align: left; text-decoration: none; color: var(--fg); }
.events li.run .run-head:hover { text-decoration: underline; }
.events.nested { margin-top: 4px; padding-left: 8px; border-left: 2px solid var(--border); }
.history-state { padding: 2px 0; }

/* older rows and closed items */
.more.older { display: inline-flex; align-items: center; gap: 5px; }
.more.older .chevron { color: var(--muted-fg); transition: transform .12s; }
.more.older[aria-expanded="true"] .chevron { transform: rotate(90deg); }
.closed-group .group-head > .icon { color: var(--success); }
.closed-body { display: flex; flex-direction: column; gap: 4px; }
.closed-note { padding: 2px 6px 2px 44px; }
.closed-item { grid-template-columns: 28px minmax(0, 1fr) minmax(62px, max-content); }
.closed-dot { width: 10px; height: 10px; margin: 4px 9px; border-radius: 50%; background: var(--success); }
.closed-dot.canceled { background: none; border: 1.5px solid var(--waiting); }
/* the narrowest sidebar: the detail gives up its indent before its words */
@media (max-width: 340px) {
  .detail { padding-left: 10px; }
  .row-note { padding-left: 10px; }
  .item { column-gap: 8px; }
}

/* the action webhook card: a header toggle opens it, saving folds it; nothing in it widens the panel */
.hook-toggle { position: relative; }
.hook-toggle[aria-expanded="true"] { background: var(--hover); color: var(--fg); }
.hook-flag { position: absolute; top: 0; right: -2px; min-width: 13px; height: 13px; padding: 0 3px; border-radius: 999px; background: var(--muted); color: var(--fg); font-size: 9px; font-weight: 700; line-height: 13px; text-align: center; box-shadow: 0 0 0 2px var(--surface); }
.hook-flag.danger { background: var(--destructive); color: #fff; }
.hook-card { display: flex; flex-direction: column; gap: 8px; min-width: 0; max-width: 100%; margin: -4px 4px 0; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--muted); font-size: 11.5px; overflow-wrap: anywhere; }
.hook-card > *, .hook-target-detail > *, .hook-step > * { min-width: 0; max-width: 100%; }
.hook-head { display: flex; align-items: flex-start; gap: 8px; }
.hook-title { flex: 1 1 auto; min-width: 0; margin: 0; font-size: 12px; font-weight: 600; }
.hook-card .act { height: auto; min-height: 24px; max-width: 100%; padding: 3px 9px; text-align: left; }
.hook-close { flex: none; }
.hook-targets { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.hook-target { display: flex; align-items: center; gap: 6px; width: 100%; min-width: 0; padding: 5px 7px; border: 1px solid transparent; border-radius: 6px; background: none; color: var(--fg); font-size: 11.5px; text-align: left; cursor: pointer; }
.hook-target:hover { background: var(--hover); }
.hook-target[aria-pressed="true"] { border-color: var(--input); background: var(--hover-solid); }
.hook-target:focus-visible, .hook-command:focus-visible, .hook-url:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.hook-name { flex: 1 1 auto; }
.hook-chip { flex: none; height: 16px; font-size: 10.5px; }
.hook-target-detail { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.hook-state { display: flex; align-items: center; gap: 6px; min-width: 0; margin: 0; font-size: 12px; }
.hook-step { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding-top: 8px; border-top: 1px solid var(--border); }
.hook-step-title { margin: 0; font-size: 11.5px; font-weight: 600; }
.hook-shells, .hook-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; }
.hook-command { display: block; width: 100%; max-width: 100%; max-height: 132px; margin: 0; padding: 7px 9px; overflow-x: auto; overflow-y: auto; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--fg); font: 10.5px/1.5 "SF Mono", SFMono-Regular, ui-monospace, Menlo, Consolas, monospace; white-space: pre; overflow-wrap: normal; word-break: normal; }
.hook-url { min-width: 0; max-width: 100%; }
.act.danger { border-color: color-mix(in srgb, var(--destructive) 55%, transparent); color: var(--destructive); }
.act.danger.solid { background: var(--destructive); border-color: transparent; color: #fff; font-weight: 600; }
.act.danger:disabled { opacity: .45; }
.hook-confirm { display: flex; flex-direction: column; gap: 5px; padding: 7px 9px; border: 1px solid color-mix(in srgb, var(--destructive) 45%, transparent); border-radius: 6px; }
.hook-hint { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; min-width: 0; }
.hook-hint .link { padding: 0; }
`
