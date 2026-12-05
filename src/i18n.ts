// Every string the plugin shows or sends, in English, French and Korean. The worker and the panel both read
// it, so it imports nothing: the panel loads modules without an extension, the worker with `.ts`.
import type { ItemStatus } from './protocol'

export type Language = 'en' | 'fr' | 'ko'

type Host = {
  document?: unknown
  navigator?: { language?: string }
  process?: { env?: Record<string, string | undefined> }
}

/** The machine's language: the panel asks its page, the worker its runtime, then `LANG`. */
export function detectLanguage(): Language {
  const host = globalThis as Host
  let locale = ''
  if (host.document !== undefined) locale = host.navigator?.language ?? ''
  else {
    try {
      locale = Intl.DateTimeFormat().resolvedOptions().locale
    } catch {
      locale = ''
    }
    if (!locale || locale === 'und') locale = host.process?.env?.LANG ?? ''
  }
  return localeLanguage(locale)
}

export function localeLanguage(locale: string): Language {
  const tag = locale.toLowerCase().split(/[-_]/)[0]
  return tag === 'ko' || tag === 'fr' ? tag : 'en'
}

let current: Language = detectLanguage()

export const language = (): Language => current

/** The language the person picked in the plugin's settings, or the machine's when they left it on auto. */
export function resolveLanguage(setting: unknown): Language {
  return setting === 'en' || setting === 'fr' || setting === 'ko' ? setting : detectLanguage()
}

/** Set from the plugin's Language setting, and by tests so they do not depend on the machine. */
export function setLanguage(next: Language): void {
  current = next
}

/** A day a relative word names, whatever language the bot wrote it in. */
export type RelativeDay = 'today' | 'tonight' | 'tomorrow' | 0 | 1 | 2 | 3 | 4 | 5 | 6

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many)

const enDate = (at: number, options: Intl.DateTimeFormatOptions) => new Date(at).toLocaleDateString('en-US', options)
const enShortDate = (at: number) => enDate(at, { month: 'short', day: 'numeric' })

const en = {
  activityCounts: (n: number, a: number, partial: string) =>
    `${n}${partial} ${n === 1 ? 'needs' : 'need'} you · ${a}${partial} active`,
  locale: 'en-US',
  shellHint: 'In Windows PowerShell 5.1 or cmd, open PowerShell 7 (pwsh) or Git Bash.',
  invalidClosedQuery: 'Invalid closed item filters',
  truncatedBoard: 'Some items are hidden because the board reached its display limit.',
  webhook: {
    detail: 'Could not read the current item',
    uncertain: 'Delivery outcome is unknown. Check the bot chat before retrying.',
    url: 'Invalid webhook URL',
    identity: 'Invalid bot identity',
    read: 'Cannot read webhook settings',
    legacyRead:
      'Cannot read the earlier webhook settings: a bot registered only there gets chat messages until they can be read.',
    save: 'Cannot save webhook settings',
    state: 'Action unavailable for this status',
    version: 'Item version changed',
    text: 'Invalid or missing action text',
    unknown: 'Unknown bot or item',
    unavailable: 'Webhook unavailable',
    network: 'Webhook connection failed',
    timeout: 'Webhook timed out',
    aborted: 'Action canceled',
    conflict: 'Webhook conflict',
    http: (status: number) => `Webhook HTTP error ${status}`
  },
  botsLabel: 'Bots',
  status: {
    needs_you: 'Needs you',
    in_progress: 'In progress',
    waiting: 'Waiting',
    planned: 'Planned',
    done: 'Done',
    canceled: 'Canceled'
  } as Record<ItemStatus | 'done' | 'canceled', string>,
  snoozedGroup: 'Snoozed',

  age: (count: number, unit: 'minute' | 'hour' | 'day') => `${count}${{ minute: 'm', hour: 'h', day: 'd' }[unit]}`,
  shortDate: enShortDate,
  dayLabel: (at: number) => enDate(at, { weekday: 'short', month: 'short', day: 'numeric' }),
  time: (at: number) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),

  deadlineOn: (_token: string, at: number) => enShortDate(at),
  overdueSince: (_token: string, at: number) => `Overdue since ${enShortDate(at)}`,
  dueToday: 'Today',
  relativeDay: (day: RelativeDay) =>
    typeof day === 'number'
      ? ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day]!
      : { today: 'Today', tonight: 'Tonight', tomorrow: 'Tomorrow' }[day],

  needYou: (count: number) => plural(count, '1 item needs you', `${count} items need you`),
  acrossBots: (count: number) => ` across ${count} bots`,
  forBot: (bot: string, text: string) => `${bot}: ${text}`,
  oldestFor: (age: string) => `Oldest one waiting for ${age}.`,
  oldestSince: (date: string) => `Oldest one waiting since ${date}.`,
  waitsOn: (note: string) => `Waiting on: ${note}`,
  more: (hidden: number) => `Show ${hidden} more`,
  pr: {
    failing: 'checks failing',
    running: 'checks running',
    passed: 'checks passed',
    open: 'open',
    draft: 'draft',
    merged: 'merged',
    closed: 'closed'
  },
  snooze: {
    tomorrow: 'tomorrow',
    monday: 'Monday',
    week: 'in a week',
    name: (day: number) => `Snooze until ${enDate(day, { weekday: 'long', month: 'long', day: 'numeric' })}, 9 AM`,
    when: (day: number) => `${enDate(day, { weekday: 'short', month: 'short', day: 'numeric' })}, 9 AM`
  },

  cutAt: (count: number) => `cut off at ${count} items`,
  answerBody: (number: number, title: string, answers: readonly { question: string; reply: string }[]) =>
    [
      `Answer from your owner to item ${number} "${title}", sent from the Bot Inbox panel.`,
      '',
      ...answers.map((answer) =>
        answers.length > 1
          ? `- ${answer.question}\n  Answer: ${answer.reply}`
          : `Question: ${answer.question}\nAnswer: ${answer.reply}`
      ),
      '',
      `Carry on accordingly, then reply in this chat or update item ${number} with orca bot item comment or set.`
    ].join('\n'),
  answerSubject: (number: number) => `Your answer to item ${number}`,
  pickAnAnswer: 'Pick or write an answer',
  noLongerNeedsYou: 'This item no longer needs your answer',
  alreadyAnswered: (bot: string) => `You already delivered an answer; waiting for ${bot} to update this item in Orca`,
  questionChanged: 'This question changed before your answer was sent. Review the updated question and answer again.',
  sendFailedOpenChat: (cause: string) =>
    `Could not deliver the answer (${cause}). Open chat to reply directly in Orca.`,
  invalidItemNumber: 'Invalid item number',
  remoteReadOnly: 'Choose or write a reply, then use Copy & Open chat to send it in the remote bot’s chat.',
  answerInFlight: 'An answer to this item is already being sent.',
  hostLabel: (name: string) => `Server ${name}`,
  unreachableHost: 'Orca could not connect to this server.',
  unknownHost: 'Select a registered Orca server.',
  discoveryFailed: (cause: string) => `Could not refresh the list of Orca servers (${cause}).`,
  invalidList: 'Orca returned an invalid environment list.',
  invalidOption: 'Orca returned an invalid CLI option value.',
  hostTimeout: 'The server exceeded the time limit for reading its items.',
  botHomeMissing: 'Could not identify a unique bot home on this server.',
  chatGone: 'This chat is no longer open in Orca',
  chatMissingBot: 'Could not identify the owning bot to reopen this chat',
  chatClosed: 'This chat is closed in Orca and cannot be reopened',
  chatClosedOpenedWorkspace: 'This chat is closed in Orca; opened the bot workspace instead',
  chatPermissionDenied: (cause: string) => `Permission denied opening this chat (${cause})`,
  chatCliFailed: (cause: string) => `Could not open this chat (${cause})`,
  readingYourAnswer: (bot: string, time: string) =>
    `Delivered to ${bot} at ${time} — waiting for Orca item status to update`,
  unreadable: (bots: readonly string[]) => `${bots.join(', ')} unreadable`,
  tooltipNothing: () => 'Bot Inbox: nothing needs you',
  tooltipIncomplete: (missing: string) => `Bot Inbox: waiting count is incomplete${missing}`,
  tooltipWaiting: (cards: string, bots: string, missing: string) => `Bot Inbox: ${cards}${bots}${missing}`,
  tooltipFailed: (reason: string) => `Bot Inbox: could not read the bots (${reason})`,
  notifyOne: (bot: string) => `${bot} needs you`,
  notifyMany: (count: number) => `${count} new items need you`,

  fields: { title: 'title', description: 'description', doneMeans: 'done criteria', status: 'status' } as Record<
    string,
    string
  >,
  movedAfterAnswer: (to: string) => `Moved to ${to} after your answer`,
  moved: (to: string) => `Moved to ${to}`,
  created: 'Item created',
  editedFields: (fields: string) => `Edited: ${fields}`,
  edited: 'Edited',

  panel: {
    title: 'Bot Inbox',
    filterByBot: 'Filter by bot',
    all: 'All',
    chooseHosts: 'Orca hosts shown',
    thisComputer: 'This computer',
    onHost: (bot: string, host: string) => `${bot} · ${host}`,
    hostShow: (host: string) => `Show the items of ${host}`,
    hostHide: (host: string) => `Hide the items of ${host}`,
    hostLast: 'At least one host stays selected.',
    hostReading: 'Not read yet',
    hostUnreachable: (reason: string | null) => `Could not be read${reason ? `: ${reason}` : ''}`,
    hostsUpdating: 'Updating the hosts shown…',
    hostsFailed: 'Could not change the hosts shown',
    itemOn: (host: string) => `On ${host}`,
    itemOnRemote: (host: string) => `On ${host}, read-only here`,
    readOnly: 'Read-only',
    webhookDelivery: 'Send to this bot’s action webhook',
    deliveryOnly:
      'Sent as a chat message only. Official owner approval (push, PR, merge) goes through Open chat or the Orca item.',
    botTitle: (bot: string, needsYou: number, open: number) =>
      `${bot}: ${needsYou ? `${needsYou} ${plural(needsYou, 'needs', 'need')} you, ` : ''}${open} open`,
    botLabel: (bot: string, needsYou: number) =>
      `${bot}${needsYou ? `, ${needsYou} ${plural(needsYou, 'needs', 'need')} you` : ''}`,
    linkedPrs: 'Linked pull requests',
    openPr: (ref: string, state: string | null) => `Open pull request ${ref} on GitHub${state ? `, ${state}` : ''}`,
    snoozedBringBack: (day: string) => `Snoozed until ${day} · Bring back`,
    snoozedInOrca: (day: string) => `Snoozed in Orca until ${day}`,
    snoozedUntil: (day: string) => `Snoozed until ${day}`,
    snooze: 'Snooze',
    snoozeMenu: 'Snooze the item until',
    waitLine: {
      needsYou: 'needs your answer',
      answered: 'handoff sent — waiting for Orca item update',
      waiting: 'is waiting',
      working: 'is working on it',
      planned: 'has it planned'
    },
    notSent: 'The answer was not sent',
    send: (reply: string | null) => (reply ? `Send "${reply}"` : 'Send answer'),
    sending: 'Sending…',
    openChatOf: (bot: string) => `Open ${bot}'s chat`,
    openChat: 'Open chat',
    copyChat: 'Copy & Open chat',
    copied: 'Answer copied.',
    copyFailed: 'Could not copy the answer.',
    pasteAnswer: 'Chat opened. Paste your answer and send it.',
    chatOpened: 'Chat opened.',

    openingChat: 'Opening…',
    sentTo: (bot: string) =>
      `Delivered to ${bot}. Waiting for Orca item status to update — check in Open chat if it stays in Needs you.`,
    deliveredPending: (bot: string, time: string) =>
      `Delivered to ${bot} at ${time} — still Needs you in Orca. Open chat to confirm or reply directly.`,
    loadingItem: 'Loading the item',
    unreadableContent: (reason: string) => `Could not read the item: ${reason}`,
    botAsks: 'What the bot asks you',
    itemStands: 'Where the item stands',
    suggested: 'Suggested answers',
    recommended: 'recommended',
    moreReplies: (count: number) => `+ ${count} more ${plural(count, 'answer', 'answers')} in the chat`,
    ownAnswer: 'Or your own answer',
    yourAnswer: 'Your answer',
    writeOwn: 'Or write your answer…',
    write: 'Write your answer…',
    freeAnswer: 'Free answer, in the chat',
    moreQuestions: (count: number) => `+ ${count} more ${plural(count, 'question', 'questions')} in the chat`,
    showLess: 'Show less',
    readMore: 'Read more',
    details: 'Details',
    history: 'History',
    older: (count: number) => `Show ${count} older`,
    you: 'You',
    newSince: 'New since your last visit',
    newPrefix: 'New, ',
    prOf: (ref: string, label: string) => `${ref}: ${label}`,
    undoTitle: (reply: string) => `Undo sending "${reply}" (4s)`,
    undoLabel: (reply: string) => `Undo sending ${reply}`,
    undo: 'Undo',
    sendingNow: 'Sending',
    sentShort: (bot: string) => `Sent to ${bot}`,
    replyTip: (reply: string, bot: string) => `Reply "${reply}" to ${bot} (chat message only, not an Orca approval)`,
    replyLabel: (reply: string, bot: string) => `Reply ${reply} to ${bot}, chat message only`,
    snoozeTomorrowKey: 'Snooze until tomorrow, 9 AM (R)',
    snoozeTomorrow: 'Snooze until tomorrow, 9 AM',
    quickCanceled: 'The item or question changed. The scheduled reply was canceled.',
    quickSent: (reply: string, bot: string, number: number) =>
      `"${reply}" delivered to ${bot}. Waiting for Orca to update item ${number}.`,
    chatNotOpened: 'The chat could not be opened',
    refresh: 'Refresh',
    readFailed: 'The items could not be read.',
    reading: 'Reading the items…',
    cannotRead: 'Could not read',
    nothingFor: (bot: string) => `${bot}: nothing needs you`,
    nothing: 'Nothing needs you',
    unread: (count: number) => `${count} unread`,
    carryOn: 'The bots carry on; their next request lands here.',
    partial: 'Some bots could not be read',
    failure: (bot: string, reason: string) => `${bot}: ${reason}`,
    refreshFailed: 'Last refresh failed',
    noneFiltered: 'No items for this filter',
    pickOther: 'Pick another bot.',
    closedToday: 'Closed today',
    kpiLabel: 'Counts by status',
    kpiFilter: (label: string) => `Show only ${label}`,
    kpiClear: (label: string) => `Clear the ${label} filter`,
    kpiUnknown: 'Press to load closed items',
    search: 'Search items',
    searchPlaceholder: 'Search title, description, bot, host…',
    searchClear: 'Clear search',
    searchNone: (query: string) => `No item matches “${query}”`,
    searchScope:
      'Searched the open items (title, question, bot, host, and the body of those the list carries or you opened) and the titles and closing notes of the closed items already loaded.',
    searchTooLong: (bytes: number) => `This search is too long to send: keep it under ${bytes} bytes.`,
    searchClosed: 'Search closed items too',
    searchCount: (count: number) => `${count} ${plural(count, 'match', 'matches')}`,
    closedSection: 'Closed',
    closedLoad: 'Load closed items',
    closedLoading: 'Loading closed items…',
    closedMore: 'Load more',
    closedPartial: 'Only part of the closed items could be read: a display limit or a failed read.',
    closedFailed: (reason: string) => `Could not read the closed items: ${reason}`,
    closedEmpty: 'No closed items',
    closedStatus: { done: 'Done', canceled: 'Canceled' } as Record<'done' | 'canceled', string>,
    closedAtUnknown: 'Closing time unknown',
    closedAtUnknownTip: 'Orca recorded no closing time: last active today, it may have closed earlier.',
    olderFold: (count: number) => `Older (${count})`,
    workersRunning: (count: number) => `${count} running`,
    workersTitle: (list: string) => `Workers:\n${list}`,
    loadingHistory: 'Loading the history…',
    historyFailed: (reason: string) => `Could not read the history: ${reason}`,
    historyNone: 'No activity recorded yet',
    retry: 'Retry',
    checkingDetail: 'Checking the latest item before sending…',
    runStatus: (count: number, latest: string) => `${count} status changes · latest: ${latest}`,
    runSource: (who: string, count: number) => `${count} events from ${who}`,
    runBot: 'the bot',
    runExpand: 'Show all',
    runCollapse: 'Fold',
    act: {
      label: 'Item actions',
      comment: 'Comment',
      done: 'Done',
      cancel: 'Cancel',
      reopen: 'Reopen',
      answer: 'Answer',
      confirm: (label: string) => `Confirm ${label}`,
      commentPlaceholder: 'Write a comment…',
      reasonPlaceholder: 'Why cancel (required)',
      notePlaceholder: 'Note (optional)',
      submit: 'Send',
      close: 'Close',
      sending: 'Sending…',
      confirming: 'Sent · confirming with Orca…',
      unknown: 'Delivery unknown · check the bot chat before sending again',
      resend: 'Checked, send again',
      timedOut: 'Not confirmed in time · check the item in Orca',
      needsWebhook: 'Set up this bot’s action webhook to act from the panel',
      failed: (reason: string) => `Not sent: ${reason}`,
      sent: (label: string) => `${label} request sent`
    },
    keysTitle: 'Keyboard shortcuts',
    keys: {
      move: 'next, previous item',
      send: 'send the recommended answer, or expand a remote item',
      fold: 'expand, collapse',
      snooze: 'snooze until tomorrow, 9 AM',
      chat: "open the bot's chat",
      help: 'show or hide this help',
      search: 'search the items'
    }
  }
}

export type Strings = typeof en

const frDate = (at: number, options: Intl.DateTimeFormatOptions) => new Date(at).toLocaleDateString('fr-FR', options)

const FRENCH_MONTH =
  /janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre/iu

const frShortDate = (at: number) => frDate(at, { day: '2-digit', month: '2-digit' })
/** A date the bot wrote in French is shown as written; one written in English as a French day. */
const frToken = (token: string, at: number) =>
  /\p{L}/u.test(token) && !FRENCH_MONTH.test(token) ? frShortDate(at) : token

const fr: Strings = {
  activityCounts: (n, a, p) => `À traiter ${n}${p} · En cours ${a}${p}`,
  locale: 'fr-FR',
  shellHint: 'Depuis Windows PowerShell 5.1 ou cmd, ouvrez PowerShell 7 (pwsh) ou Git Bash.',
  invalidClosedQuery: 'Filtres de cartes fermées invalides',
  truncatedBoard: 'Certaines cartes sont masquées car le tableau a atteint sa limite d’affichage.',
  webhook: {
    detail: 'Lecture de la carte impossible',
    uncertain: 'La réception de l’envoi est incertaine. Vérifiez le chat du bot avant de réessayer.',
    url: 'URL de webhook invalide',
    identity: 'Identité du bot invalide',
    read: 'Lecture du webhook impossible',
    legacyRead:
      'Lecture des anciens réglages webhook impossible : un bot enregistré seulement là reçoit des messages de chat en attendant.',
    save: 'Enregistrement du webhook impossible',
    state: 'Action indisponible dans cet état',
    version: 'La version a changé',
    text: 'Texte manquant ou incorrect',
    unknown: 'Bot ou carte introuvable',
    unavailable: 'Webhook indisponible',
    network: 'Connexion au webhook impossible',
    timeout: 'Délai du webhook dépassé',
    aborted: 'Action annulée',
    conflict: 'Conflit du webhook',
    http: (status: number) => `Erreur HTTP du webhook ${status}`
  },
  botsLabel: 'Bots',
  status: {
    needs_you: 'Besoin de toi',
    in_progress: 'En cours',
    waiting: 'En attente',
    planned: 'Prévu',
    done: 'Terminée',
    canceled: 'Annulée'
  },
  snoozedGroup: 'Reportées',

  age: (count, unit) => `${count} ${{ minute: 'min', hour: 'h', day: 'j' }[unit]}`,
  shortDate: frShortDate,
  dayLabel: (at) => frDate(at, { weekday: 'short', day: '2-digit', month: '2-digit' }),
  time: (at) => new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),

  deadlineOn: (token, at) => `Le ${frToken(token, at)}`,
  overdueSince: (token, at) => `Dépassée le ${frToken(token, at)}`,
  dueToday: "Aujourd'hui",
  relativeDay: (day) =>
    typeof day === 'number'
      ? ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'][day]!
      : { today: "Aujourd'hui", tonight: 'Ce soir', tomorrow: 'Demain' }[day],

  needYou: (count) => plural(count, "1 carte t'attend", `${count} cartes t'attendent`),
  acrossBots: (count) => ` chez ${count} bots`,
  forBot: (bot, text) => `${bot} : ${text}`,
  oldestFor: (age) => `La plus ancienne depuis ${age}.`,
  oldestSince: (date) => `La plus ancienne depuis le ${date}.`,
  waitsOn: (note) => `Attend : ${note}`,
  more: (hidden) => (hidden === 1 ? "Voir l'autre carte" : `Voir les ${hidden} autres`),
  pr: {
    failing: 'checks en échec',
    running: 'checks en cours',
    passed: 'checks OK',
    open: 'ouverte',
    draft: 'brouillon',
    merged: 'mergée',
    closed: 'fermée'
  },
  snooze: {
    tomorrow: 'demain',
    monday: 'lundi',
    week: 'dans une semaine',
    name: (day) => `Reporter à ${frDate(day, { weekday: 'long', day: 'numeric', month: 'long' })}, 9 h`,
    when: (day) => `${frDate(day, { weekday: 'short', day: 'numeric', month: 'short' })}, 9 h`
  },

  cutAt: (count) => `coupé à ${count} cartes`,
  answerBody: (number, title, answers) =>
    [
      `Réponse de ton propriétaire à la carte ${number} « ${title} », envoyée depuis le panneau Bot Inbox.`,
      '',
      ...answers.map((answer) =>
        answers.length > 1
          ? `- ${answer.question}\n  Réponse : ${answer.reply}`
          : `Question : ${answer.question}\nRéponse : ${answer.reply}`
      ),
      '',
      `Continue en conséquence, puis réponds dans ce chat ou mets la carte ${number} à jour avec orca bot item comment ou set.`
    ].join('\n'),
  answerSubject: (number) => `Ta réponse à la carte ${number}`,
  pickAnAnswer: 'Choisis ou écris une réponse',
  noLongerNeedsYou: "La carte n'attend plus ta réponse",
  alreadyAnswered: (bot) =>
    `Vous avez déjà transmis une réponse ; en attente que ${bot} mette la carte à jour dans Orca`,
  questionChanged:
    "La question a changé avant l'envoi de votre réponse. Relisez la nouvelle question avant de répondre.",
  sendFailedOpenChat: (cause) =>
    `Impossible de transmettre la réponse (${cause}). Ouvrez le chat pour répondre directement dans Orca.`,
  invalidItemNumber: 'Numéro de carte invalide',
  remoteReadOnly:
    'Choisissez ou rédigez une réponse, puis utilisez « Copier et ouvrir le chat » pour l’envoyer au bot distant.',
  answerInFlight: 'Une réponse à cette carte est déjà en cours d’envoi.',
  hostLabel: (name) => `Serveur ${name}`,
  unreachableHost: 'Orca n’a pas pu se connecter à ce serveur.',
  unknownHost: 'Sélectionnez un serveur Orca enregistré.',
  discoveryFailed: (cause) => `Impossible d’actualiser la liste des serveurs Orca (${cause}).`,
  invalidList: 'Orca a renvoyé une liste d’environnements invalide.',
  invalidOption: 'Orca a renvoyé une valeur d’option de commande invalide.',
  hostTimeout: 'Le délai de lecture des cartes du serveur a été dépassé.',
  botHomeMissing: 'Impossible d’identifier un espace d’accueil unique pour ce bot sur ce serveur.',
  chatGone: "Ce chat n'est plus ouvert dans Orca",
  chatMissingBot: "Impossible d'identifier le bot propriétaire pour rouvrir ce chat",
  chatClosed: 'Ce chat est fermé dans Orca et ne peut pas être rouvert',
  chatClosedOpenedWorkspace: "Ce chat est fermé dans Orca ; l'espace du bot a été ouvert à la place",
  chatPermissionDenied: (cause) => `Autorisation refusée pour ouvrir ce chat (${cause})`,
  chatCliFailed: (cause) => `Impossible d'ouvrir ce chat (${cause})`,
  readingYourAnswer: (bot, time) => `Transmise à ${bot} à ${time} — en attente de mise à jour du statut dans Orca`,
  unreadable: (bots) => (bots.length === 1 ? `${bots[0]} illisible` : `${bots.join(', ')} illisibles`),
  tooltipNothing: () => "Bot Inbox : rien ne t'attend",
  tooltipIncomplete: (missing) => `Bot Inbox : le nombre de demandes en attente est incomplet${missing}`,
  tooltipWaiting: (cards, bots, missing) => `Bot Inbox : ${cards}${bots}${missing}`,
  tooltipFailed: (reason) => `Bot Inbox : lecture impossible (${reason})`,
  notifyOne: (bot) => `${bot} a besoin de toi`,
  notifyMany: (count) => `${count} nouvelles cartes t'attendent`,

  fields: { title: 'titre', description: 'description', doneMeans: 'critère de fin', status: 'statut' },
  movedAfterAnswer: (to) => `Passée en ${to} après ta réponse`,
  moved: (to) => `Passée en ${to}`,
  created: 'Carte créée',
  editedFields: (fields) => `Modifiée : ${fields}`,
  edited: 'Modifiée',

  panel: {
    title: 'Bot Inbox',
    filterByBot: 'Filtrer par bot',
    all: 'Tous',
    chooseHosts: 'Hôtes Orca affichés',
    thisComputer: 'Cet ordinateur',
    onHost: (bot, host) => `${bot} · ${host}`,
    hostShow: (host) => `Afficher les cartes de ${host}`,
    hostHide: (host) => `Masquer les cartes de ${host}`,
    hostLast: 'Au moins un hôte reste sélectionné.',
    hostReading: 'Pas encore lu',
    hostUnreachable: (reason) => `Lecture impossible${reason ? ` : ${reason}` : ''}`,
    hostsUpdating: 'Mise à jour des hôtes affichés…',
    hostsFailed: 'Impossible de changer les hôtes affichés',
    itemOn: (host) => `Sur ${host}`,
    itemOnRemote: (host) => `Sur ${host}, en lecture seule ici`,
    readOnly: 'Lecture seule',
    webhookDelivery: 'Envoyer au webhook d’action de ce bot',
    deliveryOnly:
      'Simple message dans le chat. Pour une approbation officielle (push, PR, merge), ouvrez le chat ou la carte dans Orca.',
    botTitle: (bot, needsYou, open) => `${bot} : ${needsYou ? `${needsYou} à traiter, ` : ''}${open} ouvertes`,
    botLabel: (bot, needsYou) => `${bot}${needsYou ? `, ${needsYou} à traiter` : ''}`,
    linkedPrs: 'Pull requests liées',
    openPr: (ref, state) => `Ouvrir sur GitHub la PR ${ref}${state ? `, ${state}` : ''}`,
    snoozedBringBack: (day) => `Reportée au ${day} · Remettre`,
    snoozedInOrca: (day) => `Reportée dans Orca au ${day}`,
    snoozedUntil: (day) => `Reportée au ${day}`,
    snooze: 'Reporter',
    snoozeMenu: "Reporter la carte jusqu'à",
    waitLine: {
      needsYou: 'attend votre réponse',
      answered: 'réponse transmise — en attente de mise à jour dans Orca',
      waiting: 'attend',
      working: 'y travaille',
      planned: "l'a prévue"
    },
    notSent: "La réponse n'est pas partie",
    send: (reply) => `Envoyer ${reply ? `« ${reply} »` : 'la réponse'}`,
    sending: 'Envoi…',
    openChatOf: (bot) => `Ouvrir le chat de ${bot}`,
    openChat: 'Ouvrir le chat',
    copyChat: 'Copier et ouvrir le chat',
    copied: 'Réponse copiée.',
    copyFailed: 'Impossible de copier la réponse.',
    pasteAnswer: 'Chat ouvert. Collez votre réponse et envoyez-la.',
    chatOpened: 'Chat ouvert.',

    openingChat: 'Ouverture…',
    sentTo: (bot) =>
      `Transmise à ${bot}. En attente de mise à jour du statut dans Orca — ouvrez le chat si la carte reste en Besoin de toi.`,
    deliveredPending: (bot, time) =>
      `Transmise à ${bot} à ${time} — encore en Besoin de toi dans Orca. Ouvrez le chat pour vérifier ou répondre directement.`,
    loadingItem: 'Lecture de la carte',
    unreadableContent: (reason) => `Contenu illisible : ${reason}`,
    botAsks: 'Ce que le bot vous demande',
    itemStands: 'Où en est la carte',
    suggested: 'Réponses proposées',
    recommended: 'conseillé',
    moreReplies: (count) => `+ ${count} autres réponses dans le chat`,
    ownAnswer: 'Ou votre propre réponse',
    yourAnswer: 'Votre réponse',
    writeOwn: 'Ou écrivez votre réponse…',
    write: 'Écrivez votre réponse…',
    freeAnswer: 'Réponse libre, dans le chat',
    moreQuestions: (count) => `+ ${count} autres questions dans le chat`,
    showLess: 'Réduire',
    readMore: 'Lire la suite',
    details: 'Détail',
    history: 'Historique',
    older: (count) => `Voir les ${count} plus anciens`,
    you: 'Vous',
    newSince: 'Nouvelle depuis ton passage',
    newPrefix: 'Nouvelle, ',
    prOf: (ref, label) => `${ref} : ${label}`,
    undoTitle: (reply) => `Annuler l'envoi de « ${reply} » (4 s)`,
    undoLabel: (reply) => `Annuler l'envoi de ${reply}`,
    undo: 'Annuler',
    sendingNow: 'Envoi en cours',
    sentShort: (bot) => `Envoyée à ${bot}`,
    replyTip: (reply, bot) => `Répondre « ${reply} » à ${bot} (simple message, pas une approbation Orca)`,
    replyLabel: (reply, bot) => `Répondre ${reply} à ${bot}, simple message dans le chat`,
    snoozeTomorrowKey: 'Reporter à demain, 9 h (R)',
    snoozeTomorrow: 'Reporter à demain, 9 h',
    quickCanceled: 'La carte ou la question a changé. L’envoi prévu a été annulé.',
    quickSent: (reply, bot, number) =>
      `« ${reply} » transmis à ${bot}. En attente de mise à jour de la carte ${number} dans Orca.`,
    chatNotOpened: "Le chat n'a pas pu être ouvert",
    refresh: 'Rafraîchir',
    readFailed: "Les cartes n'ont pas pu être lues.",
    reading: 'Lecture des cartes…',
    cannotRead: 'Lecture impossible',
    nothingFor: (bot) => `${bot} : rien ne t'attend`,
    nothing: "Rien ne t'attend",
    unread: (count) => (count === 1 ? '1 non lue' : `${count} non lues`),
    carryOn: 'Les bots continuent ; leur prochaine demande arrive ici.',
    partial: 'Lecture incomplète',
    failure: (bot, reason) => `${bot} : ${reason}`,
    refreshFailed: 'Dernier rafraîchissement en échec',
    noneFiltered: 'Aucune carte pour ce filtre',
    pickOther: 'Choisis un autre bot ou un autre projet.',
    closedToday: 'Fermés aujourd’hui',
    kpiLabel: 'Nombre par statut',
    kpiFilter: (label: string) => `Afficher seulement ${label}`,
    kpiClear: (label: string) => `Retirer le filtre ${label}`,
    kpiUnknown: 'Appuie pour charger les cartes fermées',
    search: 'Rechercher',
    searchPlaceholder: 'Titre, description, bot, hôte…',
    searchClear: 'Effacer la recherche',
    searchNone: (query: string) => `Aucune carte ne correspond à « ${query} »`,
    searchScope:
      'Recherche dans les cartes ouvertes (titre, question, bot, hôte, et le contenu de celles que la liste apporte ou que vous avez ouvertes) et dans les titres et notes de clôture des cartes fermées déjà chargées.',
    searchTooLong: (bytes: number) => `Recherche trop longue pour être envoyée : moins de ${bytes} octets.`,
    searchClosed: 'Chercher aussi dans les fermées',
    searchCount: (count: number) => `${count} ${plural(count, 'résultat', 'résultats')}`,
    closedSection: 'Fermées',
    closedLoad: 'Charger les cartes fermées',
    closedLoading: 'Chargement des cartes fermées…',
    closedMore: 'Charger plus',
    closedPartial: 'Une partie seulement des cartes fermées a pu être lue : limite d’affichage ou lecture échouée.',
    closedFailed: (reason: string) => `Lecture des cartes fermées impossible : ${reason}`,
    closedEmpty: 'Aucune carte fermée',
    closedStatus: { done: 'Terminée', canceled: 'Annulée' } as Record<'done' | 'canceled', string>,
    closedAtUnknown: 'Heure de clôture inconnue',
    closedAtUnknownTip: 'Orca n’a pas noté l’heure de clôture : active aujourd’hui, elle a pu être fermée plus tôt.',
    olderFold: (count: number) => `Plus anciennes (${count})`,
    workersRunning: (count: number) => `${count} en cours`,
    workersTitle: (list: string) => `Workers :\n${list}`,
    loadingHistory: 'Chargement de l’historique…',
    historyFailed: (reason: string) => `Lecture de l’historique impossible : ${reason}`,
    historyNone: 'Aucune activité pour l’instant',
    retry: 'Réessayer',
    checkingDetail: 'Vérification de la carte avant l’envoi…',
    runStatus: (count: number, latest: string) => `${count} changements de statut · dernier : ${latest}`,
    runSource: (who: string, count: number) => `${count} événements de ${who}`,
    runBot: 'le bot',
    runExpand: 'Tout afficher',
    runCollapse: 'Replier',
    act: {
      label: 'Actions de la carte',
      comment: 'Commenter',
      done: 'Terminer',
      cancel: 'Annuler',
      reopen: 'Rouvrir',
      answer: 'Répondre',
      confirm: (label: string) => `Confirmer : ${label}`,
      commentPlaceholder: 'Écris un commentaire…',
      reasonPlaceholder: 'Raison de l’annulation (requise)',
      notePlaceholder: 'Note (facultative)',
      submit: 'Envoyer',
      close: 'Fermer',
      sending: 'Envoi…',
      confirming: 'Envoyé · confirmation par Orca…',
      unknown: 'Livraison incertaine · vérifie le chat du bot avant de renvoyer',
      resend: 'Vérifié, renvoyer',
      timedOut: 'Pas de confirmation à temps · vérifie la carte dans Orca',
      needsWebhook: 'Configure le webhook d’actions de ce bot pour agir depuis le panneau',
      failed: (reason: string) => `Non envoyé : ${reason}`,
      sent: (label: string) => `Demande « ${label} » envoyée`
    },
    keysTitle: 'Raccourcis clavier',
    keys: {
      move: 'carte suivante, précédente',
      send: 'envoyer la réponse conseillée, ou déplier une carte distante',
      fold: 'déplier, replier',
      snooze: 'reporter à demain, 9 h',
      chat: 'ouvrir le chat du bot',
      help: 'afficher ou masquer cette aide',
      search: 'rechercher dans les cartes'
    }
  }
}

const koDate = (at: number, options: Intl.DateTimeFormatOptions) => new Date(at).toLocaleDateString('ko-KR', options)
const koShortDate = (at: number) => koDate(at, { month: 'long', day: 'numeric' })
const koDay = (at: number) => koDate(at, { month: 'long', day: 'numeric', weekday: 'short' })
const ko: Strings = {
  activityCounts: (n, a, p) => `답변 필요 ${n}${p} · 진행 중 ${a}${p}`,
  locale: 'ko-KR',
  shellHint: 'Windows PowerShell 5.1이나 cmd에서는 PowerShell 7(pwsh) 또는 Git Bash를 여세요.',
  invalidClosedQuery: '닫힌 항목 검색 조건이 올바르지 않습니다',
  truncatedBoard: '보드 표시 한도에 도달해 일부 항목을 생략했습니다.',
  webhook: {
    detail: '항목의 최신 상세 정보를 읽을 수 없습니다',
    uncertain: '전송의 도착 여부를 확인할 수 없습니다. 재시도 전 봇 채팅을 확인하세요.',
    url: 'Webhook URL이 올바르지 않습니다',
    identity: '봇 식별자가 올바르지 않습니다',
    read: 'Webhook 설정을 읽을 수 없습니다',
    legacyRead:
      '이전 Webhook 설정을 읽을 수 없습니다. 그곳에만 등록된 봇은 읽을 수 있을 때까지 채팅 메시지로 전달됩니다.',
    save: 'Webhook 설정을 저장할 수 없습니다',
    state: '현재 상태에서는 실행할 수 없습니다',
    version: '항목 버전이 변경되었습니다',
    text: '액션 내용을 확인하세요',
    unknown: '봇 또는 항목을 찾을 수 없습니다',
    unavailable: 'Webhook이 설정되지 않았습니다',
    network: 'Webhook 연결에 실패했습니다',
    timeout: 'Webhook 응답 시간이 초과되었습니다',
    aborted: '요청이 취소되었습니다',
    conflict: 'Webhook 충돌이 발생했습니다',
    http: (status: number) => `Webhook HTTP 오류 ${status}`
  },
  botsLabel: '봇',
  status: {
    needs_you: '답변 필요',
    in_progress: '진행 중',
    waiting: '대기 중',
    planned: '예정',
    done: '완료',
    canceled: '취소됨'
  },
  snoozedGroup: '나중에 보기',
  age: (n, u) => n + { minute: '분', hour: '시간', day: '일' }[u],
  shortDate: koShortDate,
  dayLabel: koDay,
  time: (at) => new Date(at).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' }),
  deadlineOn: (_, at) => koShortDate(at),
  overdueSince: (_, at) => `${koShortDate(at)} 기한 지남`,
  dueToday: '오늘',
  relativeDay: (d) =>
    typeof d === 'number'
      ? ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'][d]!
      : { today: '오늘', tonight: '오늘 밤', tomorrow: '내일' }[d],
  needYou: (n) => `답변이 필요한 항목 ${n}개`,
  acrossBots: (n) => ` · 봇 ${n}개`,
  forBot: (b, s) => `${b} · ${s}`,
  oldestFor: (a) => `가장 오래 기다린 항목은 ${a}째 대기 중입니다.`,
  oldestSince: (d) => `가장 오래된 항목은 ${d}부터 대기 중입니다.`,
  waitsOn: (s) => `기다리는 내용: ${s}`,
  more: (n) => `${n}개 더 보기`,
  pr: {
    failing: '검사 실패',
    running: '검사 중',
    passed: '검사 통과',
    open: '열림',
    draft: '초안',
    merged: '병합됨',
    closed: '닫힘'
  },
  snooze: {
    tomorrow: '내일',
    monday: '월요일',
    week: '일주일 뒤',
    name: (d) => `${koDay(d)} 오전 9시까지 미루기`,
    when: (d) => `${koDay(d)} 오전 9시`
  },
  cutAt: (n) => `${n}개까지만 표시`,
  answerBody: (n, title, answers) =>
    [
      `봇 받은편지함에서 보낸 항목 ${n} 「${title}」에 대한 소유자의 답변입니다.`,
      '',
      ...answers.map((a) => `질문: ${a.question}\n답변: ${a.reply}`),
      '',
      `답변에 따라 진행한 뒤 이 채팅에 회신하거나 orca bot item comment 또는 set 명령으로 항목 ${n}을 업데이트하세요.`
    ].join('\n'),
  answerSubject: (n) => `항목 ${n}에 대한 답변`,
  pickAnAnswer: '답변을 선택하거나 입력하세요.',
  noLongerNeedsYou: '이 항목에는 더 이상 답변이 필요하지 않습니다.',
  alreadyAnswered: (b) => `이미 답변을 보냈습니다. ${b}의 항목 업데이트를 기다리고 있습니다.`,
  questionChanged: '질문이 변경되었습니다. 새 질문을 확인하고 다시 답변하세요.',
  sendFailedOpenChat: (c) => `답변을 보내지 못했습니다 (${c}). 채팅을 열어 직접 답변하세요.`,
  invalidItemNumber: '항목 번호가 올바르지 않습니다.',
  remoteReadOnly: '원격 항목은 봇 채팅에서 답변하세요. 여기서 답변을 작성하고 복사할 수 있습니다.',
  answerInFlight: '이 항목에 답변을 보내는 중입니다.',
  hostLabel: (n) => `서버 ${n}`,
  unreachableHost: '서버에 연결하지 못했습니다.',
  unknownHost: '등록된 Orca 서버를 선택하세요.',
  discoveryFailed: (c) => `서버 목록을 갱신하지 못했습니다 (${c}).`,
  invalidList: 'Orca 환경 목록이 올바르지 않습니다.',
  invalidOption: 'CLI 옵션 값이 올바르지 않습니다.',
  hostTimeout: '서버의 항목 조회 시간이 초과되었습니다.',
  botHomeMissing: '이 서버에서 봇 작업 공간을 특정하지 못했습니다.',
  chatGone: 'Orca에서 채팅이 더 이상 열려 있지 않습니다.',
  chatMissingBot: '채팅을 다시 열 봇을 찾지 못했습니다.',
  chatClosed: '닫힌 채팅을 다시 열 수 없습니다.',
  chatClosedOpenedWorkspace: '채팅이 닫혀 봇 작업 공간을 열었습니다.',
  chatPermissionDenied: (c) => `채팅을 열 권한이 없습니다 (${c}).`,
  chatCliFailed: (c) => `채팅을 열지 못했습니다 (${c}).`,
  readingYourAnswer: (b, t) => `${t}에 ${b}에게 보냈습니다. 항목 업데이트를 기다리는 중입니다.`,
  unreadable: (b) => `읽지 못한 봇: ${b.join(', ')}`,
  tooltipNothing: () => '봇 받은편지함 · 답변할 항목 없음',
  tooltipIncomplete: (m) => `일부 항목을 집계하지 못했습니다${m}`,
  tooltipWaiting: (c, b, m) => `봇 받은편지함 · ${c}${b}${m}`,
  tooltipFailed: (r) => `봇을 읽지 못했습니다 (${r}).`,
  notifyOne: (b) => `${b}에게 답변이 필요합니다`,
  notifyMany: (n) => `답변할 새 항목 ${n}개`,
  fields: { title: '제목', description: '설명', doneMeans: '완료 기준', status: '상태' },
  movedAfterAnswer: (s) => `답변 후 상태 변경 · ${s}`,
  moved: (s) => `상태 변경 · ${s}`,
  created: '항목 생성',
  editedFields: (f) => `수정한 필드: ${f}`,
  edited: '수정됨',
  panel: {
    title: '봇 받은편지함',
    filterByBot: '봇으로 필터링',
    all: '전체',
    chooseHosts: '표시할 Orca 호스트',
    thisComputer: '이 컴퓨터',
    onHost: (b, h) => `${b} · ${h}`,
    hostShow: (h) => `${h} 항목 표시`,
    hostHide: (h) => `${h} 항목 숨기기`,
    hostLast: '호스트를 하나 이상 선택하세요.',
    hostReading: '아직 읽지 않음',
    hostUnreachable: (r) => `읽지 못했습니다${r ? ' · ' + r : ''}`,
    hostsUpdating: '호스트 갱신 중…',
    hostsFailed: '호스트 선택을 변경하지 못했습니다.',
    itemOn: (h) => `${h} 항목`,
    itemOnRemote: (h) => `${h} 항목 · 읽기 전용`,
    readOnly: '읽기 전용',
    webhookDelivery: '이 봇의 액션 Webhook으로 전송',
    deliveryOnly: '봇에게 채팅 메시지로 전달합니다. 푸시, PR, 병합 등 소유자 승인은 채팅이나 Orca 항목에서 진행하세요.',
    botTitle: (b, n, o) => `${b} · 답변 필요 ${n}개 · 열린 항목 ${o}개`,
    botLabel: (b, n) => `${b} · 답변 필요 ${n}개`,
    linkedPrs: '연결된 풀 리퀘스트',
    openPr: (r, s) => `GitHub에서 ${r} 열기${s ? ' · ' + s : ''}`,
    snoozedBringBack: (d) => `${d}까지 미룸 · 지금 보기`,
    snoozedInOrca: (d) => `Orca에서 ${d}까지 미룸`,
    snoozedUntil: (d) => `${d}까지 미룸`,
    snooze: '미루기',
    snoozeMenu: '다시 표시할 시간',
    waitLine: {
      needsYou: '답변 필요',
      answered: '답변 전송됨 · 봇 처리 대기 중',
      waiting: '대기 중',
      working: '작업 중',
      planned: '작업 예정'
    },
    notSent: '답변을 보내지 못했습니다.',
    send: (r) => (r ? `「${r}」 보내기` : '답변 보내기'),
    sending: '전송 중…',
    openChatOf: (b) => `${b} 채팅 열기`,
    openChat: '채팅 열기',
    openingChat: '여는 중…',
    copyChat: '복사하고 채팅 열기',
    copied: '답변을 복사했습니다.',
    copyFailed: '답변을 복사하지 못했습니다.',
    pasteAnswer: '채팅을 열었습니다. 답변을 붙여넣어 보내세요.',
    chatOpened: '채팅을 열었습니다.',
    sentTo: (b) => `${b}에게 답변을 보냈습니다. 아직 답변 필요 상태입니다. 채팅에서 처리 여부를 확인하세요.`,
    deliveredPending: (b, t) =>
      `${t}에 ${b}에게 답변을 보냈습니다. 아직 답변 필요 상태입니다. 채팅에서 처리 여부를 확인하세요.`,
    loadingItem: '항목 읽는 중',
    unreadableContent: (r) => `항목을 읽지 못했습니다 · ${r}`,
    botAsks: '봇의 질문',
    itemStands: '항목 현황',
    suggested: '제안된 답변',
    recommended: '추천',
    moreReplies: (n) => `채팅에 답변 ${n}개 더 있음`,
    ownAnswer: '직접 입력할 답변',
    yourAnswer: '내 답변',
    writeOwn: '또는 직접 입력하세요…',
    write: '답변을 입력하세요…',
    freeAnswer: '채팅에서 자유롭게 답변하세요.',
    moreQuestions: (n) => `채팅에 질문 ${n}개 더 있음`,
    showLess: '접기',
    readMore: '더 읽기',
    details: '세부 정보',
    history: '기록',
    older: (n) => `이전 기록 ${n}개 보기`,
    you: '나',
    newSince: '지난 방문 이후 새 항목',
    newPrefix: '새 항목, ',
    prOf: (r, l) => `${r} · ${l}`,
    undoTitle: (r) => `「${r}」 전송 취소 (4초)`,
    undoLabel: (r) => `「${r}」 전송 취소`,
    undo: '취소',
    sendingNow: '전송 중',
    sentShort: (b) => `${b}에게 전송됨`,
    replyTip: (r, b) => `${b}에게 「${r}」 보내기 (채팅 메시지 전용)`,
    replyLabel: (r, b) => `${b}에게 「${r}」 메시지 보내기`,
    snoozeTomorrowKey: '내일 오전 9시까지 미루기 (R)',
    snoozeTomorrow: '내일 오전 9시까지 미루기',
    quickCanceled: '항목이나 질문이 변경되어 예약한 답변 전송을 취소했습니다.',
    quickSent: (r, b, n) => `${b}에게 「${r}」 전송됨 · 항목 ${n} 업데이트 대기 중`,
    chatNotOpened: '채팅을 열지 못했습니다.',
    refresh: '새로 고침',
    readFailed: '항목을 읽지 못했습니다.',
    reading: '항목을 읽는 중…',
    cannotRead: '읽기 실패',
    nothingFor: (b) => `${b}에 답변할 항목이 없습니다`,
    nothing: '답변할 항목이 없습니다',
    unread: (n) => `읽지 않음 ${n}개`,
    carryOn: '봇이 다음 요청을 보내면 여기에 표시됩니다.',
    partial: '일부 봇을 읽지 못했습니다.',
    failure: (b, r) => `${b} · ${r}`,
    refreshFailed: '최근 갱신 실패',
    noneFiltered: '필터에 맞는 항목이 없습니다',
    pickOther: '다른 봇을 선택하세요.',
    closedToday: '닫힘(오늘)',
    kpiLabel: '상태별 건수',
    kpiFilter: (label: string) => `${label}만 보기`,
    kpiClear: (label: string) => `${label} 필터 해제`,
    kpiUnknown: '눌러서 닫힌 항목 불러오기',
    search: '항목 검색',
    searchPlaceholder: '제목·본문·봇·호스트 검색…',
    searchClear: '검색 지우기',
    searchNone: (query: string) => `“${query}”와 일치하는 항목이 없습니다`,
    searchScope:
      '열린 항목(제목·질문·봇·호스트, 목록에 함께 온 본문이나 열어 본 본문)과 이미 불러온 닫힌 항목의 제목·종료 메모에서 찾았습니다.',
    searchTooLong: (bytes: number) => `검색어가 너무 길어 보낼 수 없습니다. ${bytes}바이트 이하로 줄여 주세요.`,
    searchClosed: '닫힌 항목에서도 찾기',
    searchCount: (count: number) => `${count}건 일치`,
    closedSection: '닫힌 항목',
    closedLoad: '닫힌 항목 불러오기',
    closedLoading: '닫힌 항목을 불러오는 중…',
    closedMore: '더 불러오기',
    closedPartial: '닫힌 항목 일부만 읽었습니다. 표시 상한이나 읽기 실패 때문입니다.',
    closedFailed: (reason: string) => `닫힌 항목을 읽지 못했습니다: ${reason}`,
    closedEmpty: '닫힌 항목이 없습니다',
    closedStatus: { done: '완료', canceled: '취소' } as Record<'done' | 'canceled', string>,
    closedAtUnknown: '종료 시각 미확인',
    closedAtUnknownTip: 'Orca에 종료 시각 기록이 없습니다. 오늘 활동했지만 그 전에 닫혔을 수 있습니다.',
    olderFold: (count: number) => `오래된 항목 ${count}건`,
    workersRunning: (count: number) => `실행 중 ${count}`,
    workersTitle: (list: string) => `워커:\n${list}`,
    loadingHistory: '이력을 불러오는 중…',
    historyFailed: (reason: string) => `이력을 읽지 못했습니다: ${reason}`,
    historyNone: '아직 기록된 활동이 없습니다',
    retry: '다시 시도',
    checkingDetail: '보내기 전에 최신 항목을 확인하는 중…',
    runStatus: (count: number, latest: string) => `상태 변경 ${count}건 · 최근: ${latest}`,
    runSource: (who: string, count: number) => `${who}의 이벤트 ${count}건`,
    runBot: '봇',
    runExpand: '펼쳐 보기',
    runCollapse: '접기',
    act: {
      label: '항목 액션',
      comment: '댓글',
      done: '완료',
      cancel: '취소',
      reopen: '재개',
      answer: '답변',
      confirm: (label: string) => `${label} 확인`,
      commentPlaceholder: '댓글을 쓰세요…',
      reasonPlaceholder: '취소 이유(필수)',
      notePlaceholder: '메모(선택)',
      submit: '보내기',
      close: '닫기',
      sending: '보내는 중…',
      confirming: '보냄 · Orca에서 확인 중…',
      unknown: '전송 여부 불명 · 다시 보내기 전에 봇 채팅을 확인하세요',
      resend: '확인했고 다시 보내기',
      timedOut: '제시간에 확인되지 않음 · Orca에서 항목을 확인하세요',
      needsWebhook: '이 봇의 액션 Webhook을 설정하면 패널에서 바로 실행할 수 있습니다',
      failed: (reason: string) => `보내지 못했습니다: ${reason}`,
      sent: (label: string) => `${label} 요청을 보냈습니다`
    },
    keysTitle: '키보드 단축키',
    keys: {
      move: '다음 또는 이전 항목',
      send: '추천 답변 보내기 또는 원격 항목 펼치기',
      fold: '펼치기 또는 접기',
      snooze: '내일 오전 9시까지 미루기',
      chat: '봇 채팅 열기',
      help: '도움말 표시 또는 숨기기',
      search: '항목 검색'
    }
  }
}

/** The strings of the language in use, read at each call so a test can switch it. */
export const t = (): Strings => ({ en, fr, ko })[current]
