/**
 * The in-app "What's new" feed: one entry per P3 Code release, newest first, written for the
 * person using the app. A user-visible `exowatt:` PR adds its bullet to the top `next` entry;
 * the release workflow renames it and starts a fresh `next` (exowatt/README.md "Changelog").
 */

export const EXOWATT_CHANGELOG_NEXT_VERSION = "next";
export const EXOWATT_CHANGELOG_ROUTE = "/changelog" as const;
export const EXOWATT_CHANGELOG_LABEL = "What's new";

export interface ExowattChangelogRelease {
  /** `0.0.38-exowatt.23`, or `next` for the entry the next release will carry. */
  readonly version: string;
  /** ISO date the release was published (`YYYY-MM-DD`); omitted for `next`. */
  readonly date?: string;
  /** Upstream T3 Code version the build is based on. */
  readonly upstream: string;
  /** Optional one-line theme for the release. */
  readonly title?: string;
  readonly items: ReadonlyArray<string>;
}

export const EXOWATT_CHANGELOG: ReadonlyArray<ExowattChangelogRelease> = [
  {
    version: EXOWATT_CHANGELOG_NEXT_VERSION,
    upstream: "0.1.10",
    items: [
      "Automatic model picks for subagents and delegated tasks keep working once Exowatt's routing service asks for a key: P3 sends the one your organization sign-in provides. Without it, subagents simply use the model they would have used anyway.",
    ],
  },
  {
    version: "0.1.10-exowatt.2252",
    date: "2026-12-04",
    upstream: "0.1.10",
    items: [
      "Threads running on another machine, like your devbox, show that machine's small icon at the end of their first line in the sidebar, so you can tell them from this machine's threads at a glance. Threads on this machine show nothing extra.",
    ],
  },
  {
    version: "0.1.10-exowatt.2248",
    date: "2026-12-01",
    upstream: "0.1.10",
    items: [
      "Romeo the pet now shows up as soon as Pets is on, sits bottom-right out of the way, and watches all your threads: he waves when one needs you and a small bubble says which (click it to open that thread).",
      "Meet Koi, a pet koi drawn in the Koi theme's dots and glyphs. It shows up by itself with the Koi theme (Romeo with the others), surfaces with ripples when a thread needs you, and a click on it opens that thread.",
      "Pets keep out of your way: the pet sits in the empty space beside the chat and never over messages or the box you type in, and its bubbles always fade on their own. Settings › Customize › Pets is simpler too.",
      "No more Connect FluxBots button at the top of the sidebar. Connect and pin bots in Settings › Sharing & access › FluxBots; pinned bots still show in the sidebar.",
      "Calmer sidebar: thread rows from your other machines no longer get a colored stripe on the left, and the Phi status line above the message box is gone.",
      "The message box no longer bounces while you type: it grows into the full box once when your message outgrows the slim bar, stays put while you fix a typo there, and slims back only after you delete about a word.",
      "On a new thread, the message box stays centered when a long message wraps it into the full box, instead of dropping to the bottom of the window and jumping back.",
    ],
  },
  {
    version: "0.1.10-exowatt.2247",
    date: "2026-11-26",
    upstream: "0.1.10",
    items: [
      "P3 Code is now signed by Exowatt and notarized by Apple, so macOS opens it like any other trusted app. A download from the release page opens without the security warning too.",
    ],
  },
  {
    version: "0.1.10-exowatt.2246",
    date: "2026-11-26",
    upstream: "0.1.10",
    items: [
      "A new Clonk theme: a dark dotted backdrop with a soft haze behind the chat. Pick it in Settings › Customize › Colors & themes.",
      "A new Koi theme: an animated night pond of koi, ripples and lily pads drawn in dots and ASCII, fading to calm dark behind the chat. It pauses while P3 is in the background and holds still with Reduce Motion.",
      "The message box is one slim bar now, with + to attach, and it grows when you need more room. The row under it shows your branch and context use.",
    ],
  },
  {
    version: "0.1.10-exowatt.2245",
    date: "2026-11-26",
    upstream: "0.1.10",
    items: [
      "Bots are in the sidebar for everyone now. Click Connect FluxBots, paste your Lightspeed token, then pin up to two bots to chat with them. Turn it off in Settings › Sharing & access › FluxBots.",
      'Bots chats and the FluxBots link now work on the office network and VPN, which used to show "Could not reach FluxBots (Transport error)". P3 talks to fluxbots.apps.exowatt.com now.',
      "Choose what each of your FluxBots may do in P3: start threads (as before), also reply in threads it is part of, or full access to read, search and message any of your threads. Set it beside each bot in Settings › Sharing & access › FluxBots.",
    ],
  },
  {
    version: "0.1.10-exowatt.2244",
    date: "2026-11-23",
    upstream: "0.1.10",
    items: [
      "The context-window ring is back beside the send button. The 0.1.10 update had moved it into Thread details only; hover the ring again for usage, estimated cost, prompt cache and Compact context.",
      "Chat with your FluxBots in P3: add your Lightspeed token in Settings › Sharing & access › FluxBots, turn on Show Bots in the sidebar, and pin up to two bots. Approvals and bot settings stay in Lightspeed.",
    ],
  },
  {
    version: "0.1.10-exowatt.2243",
    date: "2026-11-18",
    upstream: "0.1.10",
    items: [
      "Phi background subagents now update live: their rows and child threads show each step as it happens, instead of only at launch and when they finish.",
      "Threads the old default left open on the Hub now start with the panel closed (one time). After that the panel stays the way you leave it.",
    ],
  },
  {
    version: "0.1.10-exowatt.2242",
    date: "2026-11-17",
    upstream: "0.1.10",
    items: [
      'The Hub panel no longer opens on every new thread. Turn "Open Hub on new threads" back on from the Hub\'s menu if you want it.',
      "Give each project its own theme in Settings › Projects › Theme, or ask an agent. Its threads show that theme on web and desktop, and threads in other projects keep yours.",
      "Thread details now lead with what the thread is doing or waiting on and the newest things it made, and show branch and git rows only once a thread touches git. Open in editor and Initialize Git are gone, and project scripts start hidden.",
    ],
  },
  {
    version: "0.1.10-exowatt.2241",
    date: "2026-11-17",
    upstream: "0.1.10",
    items: [
      "Custom themes: ask an agent to restyle P3 with your own colors and CSS, or edit a theme's CSS in Settings › Customize. P3 now runs on upstream T3 Code 0.1.10.",
      "Agents coordinating other threads can call `thread_watch` instead of waiting in `thread_listen`: they get one combined update when watched threads finish, need you, fail or go quiet, so a coordinator wakes far less often. `thread_unwatch` stops it.",
    ],
  },
  {
    version: "0.1.8-exowatt.2240",
    date: "2026-11-12",
    upstream: "0.1.8",
    items: [
      "Save a model with its effort, like Opus · High, from the model picker. Saved combos show in Favorites, and picking one sets both the model and the effort.",
      "Set as default makes the model and effort you're on the default for new threads on this computer. Your default stays when your organization changes its own; Use organization default goes back to it.",
    ],
  },
  {
    version: "0.1.8-exowatt.2239",
    date: "2026-11-12",
    upstream: "0.1.8",
    items: [
      "Your organization's default model now follows P3 Cloud: when an admin changes it, new threads start on the new one. A model you pick yourself as your default stays until the admin changes it again.",
      "Check for updates also refreshes your P3 Cloud setup right away (models, efforts, default model and tools), so you don't wait for the hourly refresh.",
      "With your organization's simple model picker, the effort column is back next to the tiers, so you can change a model's effort without changing tiers.",
    ],
  },
  {
    version: "0.1.8-exowatt.2238",
    date: "2026-11-12",
    upstream: "0.1.8",
    items: [
      "Sign in with Exowatt is one click: P3 Code opens your browser, P3 Cloud signs you in and sends you straight back. No code to approve. The P3 Cloud row in the sidebar now signs you in right there and shows Finish in your browser with Cancel. On a server on another computer, such as a devbox, or with Use a code instead, you approve a code as before.",
      "Your organization can set the default effort for each model in P3 Cloud; P3 Code starts each model at it until you pick another.",
    ],
  },
  {
    version: "0.1.8-exowatt.2237",
    date: "2026-11-12",
    upstream: "0.1.8",
    items: [
      "Fixed: with the simple Phi model picker, the model button showed only the model's name, such as Opus, when Phi's default effort is one that model doesn't have. It now shows the effort the model really runs at, such as Opus · Max.",
    ],
  },
  {
    version: "0.1.8-exowatt.2236",
    date: "2026-11-12",
    upstream: "0.1.8",
    items: [
      "The simple Phi model picker now shows the tiers your organization chooses in P3 Cloud, in its order, each with only the models it puts there.",
      "Dictation shows what you're saying as ghost text right in the composer again, where the transcript will land, instead of in a panel below it.",
      'Phonon-2 dictation keeps its live text updating however long you speak, and now follows your dictionary, including terms with numbers said aloud, so "P three code" comes out as P3 Code.',
      "Hovering the context ring shows usage again: the thread's estimated cost and the last turn's share for Phi, and how much of the last request came from the prompt cache. When Phi has no price for the model, the hover now says so instead of leaving the cost out.",
      "The bottom-left corner of the sidebar is now your P3 Cloud: your picture and name once you're signed in, or a button to connect to a P3 Cloud. Click it to sign in, check your approval or sign out.",
      "Fixed: Sign in with Exowatt could not add your models to Phi when Phi's models.json has comments. P3 now reads it as Phi does and keeps your comments when it adds models.",
      'Fixed: asking an agent on a devbox to link your Mac failed with "could not reach" even though the Mac answered over Tailscale. A link now uses the Mac\'s Tailscale address, and when no address works the error says why for each one.',
      "Fixed: with the simple Phi model picker, the model button could leave out the tier, reading Opus instead of Opus · High, until you picked one. It now shows the tier the model runs at, and the picker opens on it.",
    ],
  },
  {
    version: "0.1.8-exowatt.2235",
    date: "2026-11-11",
    upstream: "0.1.8",
    items: [
      "Sign in with Exowatt now shows the sign-in link to open or copy when your browser does not open it. If P3 cannot reach the sign-in server, it says so, points to macOS's Local Network setting and offers Try again.",
      "A simpler Phi model picker, when your organization turns it on in P3 Cloud: pick an effort (Low, Medium, High or Max), then a model by its short name, such as Opus or Sol. The model button then reads, for example, Opus · High.",
    ],
  },
  {
    version: "0.1.8-exowatt.2234",
    date: "2026-11-11",
    upstream: "0.1.8",
    items: [
      "The Phi model picker now shows only the models your organization allows in P3 Cloud. Before, it also kept every model Phi had listed before you signed in.",
    ],
  },
  {
    version: "0.1.8-exowatt.2233",
    date: "2026-11-11",
    upstream: "0.1.8",
    items: [
      "P3 now offers Phi only by default. Other agents, such as Claude, appear when your organization turns them on in P3 Cloud.",
      "When Claude is on, setup checks that your Claude sign-in still works and, if it has expired, lets you sign in again without leaving P3. A Claude thread that fails because you are signed out now says how to sign in.",
    ],
  },
  {
    version: "0.1.8-exowatt.2232",
    date: "2026-11-10",
    upstream: "0.1.8",
    items: [
      "Phonon-2 is back for voice input on Apple silicon Macs: it is the recommended English model in Settings › Voice, transcribes on the Apple Neural Engine and is the fastest choice there. Download it once (about 330 MB, plus a minute of one-time preparation).",
      "On the desktop app, voice input now transcribes on this Mac until you choose otherwise, so your audio stays on the device. If you picked another environment, Settings › Voice offers Use this Mac when this Mac can run Phonon-2.",
    ],
  },
  {
    version: "0.1.8-exowatt.1013",
    date: "2026-11-09",
    upstream: "0.1.8",
    items: [
      "Sign in with your organization: when your company's policy names a sign-in server, the welcome screen and Settings › Sharing & access show a Sign in button. One browser sign-in sets up Phi with your own model key (kept in the macOS keychain), your team's skills and tools, and a default model. Sign out removes the key again. Without that policy nothing changes.",
      "Sign in with Exowatt works out of the box: P3 signs in to P3 Cloud, adds your gateway models to Phi, sets Phi's default model if you have none, and gives Phi sessions your team's other keys, such as Jev's. Once signed in, Settings shows your group and how many models you have.",
    ],
  },
  {
    version: "0.1.8-exowatt.226",
    date: "2026-11-08",
    upstream: "0.1.8",
    items: [
      "P3 Code now runs on T3 Code 0.1.8 (nightly of November 8): upstream's new design, the simpler composer with one control for model and effort, the filling context meter and upstream's voice input.",
      "Dictation is upstream's voice input now (⇧⌘D). P3's own dictation, its on-device models and the ⇧⌘Space shortcut are gone.",
      "The accent follows your theme by default. P3's accent colors are still in Settings › Customize › Appearance.",
      "P3's agent tools, feads and the links between your environments moved to Settings › Sharing & access.",
    ],
  },
  {
    version: "0.1.3-exowatt.223",
    date: "2026-11-06",
    upstream: "0.1.3",
    items: [
      "Removed the experimental Orchestrator tab and generated UI. Replies that still carry a p3-ui block no longer show its raw JSON.",
      "Customize is gone from the top of the sidebar, which is back to upstream's clean header. Open it from Settings › Customize.",
    ],
  },
  {
    version: "0.1.3-exowatt.220",
    date: "2026-11-06",
    upstream: "0.1.3",
    items: [
      "Fixed: links between your environments (Agents reach my other environments) were never saved, so agents could not reach a connected devbox. The inbound setting can now only be changed on This device, where it applies.",
    ],
  },
  {
    version: "0.1.3-exowatt.216",
    date: "2026-11-04",
    upstream: "0.1.3",
    items: [
      "SSH connections now finish on high-latency networks instead of timing out on every health check. The default check allows five seconds, including for older saved one- or two-second preferences.",
    ],
  },
  {
    version: "0.1.3-exowatt.214",
    date: "2026-10-31",
    upstream: "0.1.3",
    items: [
      "Agents reach my other environments now keeps its link: the desktop no longer revokes each session it creates on the other environment moments after creating it, so desktop agents can actually reach your other environments' threads.",
      "New in Settings › Integrations: Agents from my other environments may act here. SSH-connected environments (such as a devbox) can now reach back into the machine running the desktop app while it is connected, at most at the permission level you pick. It is off by default, so turn it on there to allow it. This control is set per environment, never for all at once, and it only matters on the machine running the desktop app; it does not affect Agents reach my other environments, which keeps working unchanged after upgrading.",
    ],
  },
  {
    version: "0.1.3-exowatt.210",
    date: "2026-10-30",
    upstream: "0.1.3",
    items: [
      "Desktop agents can now reach threads on your other connected P3 environments. Turn on Settings › Integrations › Agents reach my other environments to let them list, read, message and start threads there; linked sessions appear under Authorized Clients on each environment.",
    ],
  },
  {
    version: "0.1.3-exowatt.207",
    date: "2026-10-29",
    upstream: "0.1.3",
    items: [
      "The live dictation preview now appears right in the composer, at the spot your words will land, instead of in the small recording pill.",
    ],
  },
  {
    version: "0.1.3-exowatt.205",
    date: "2026-10-29",
    upstream: "0.1.3",
    items: [
      "Local dictation on Apple silicon Macs now uses Phonon-2 by default: a more accurate English model that runs on the Neural Engine and transcribes in a few hundredths of a second. Download it once (about 330 MB) in Settings \u203a General \u203a Dictation; the first time, the Mac also takes about a minute to prepare it.",
    ],
  },
  {
    version: "0.1.3-exowatt.203",
    date: "2026-10-29",
    upstream: "0.1.3",
    items: [
      "On-device dictation can now show what it heard while you're still talking: a provisional preview appears in the recording pill, and your final transcript still replaces it once you stop. Turn it off with \u201cShow text while speaking\u201d in Settings \u203a General \u203a Dictation.",
    ],
  },
  {
    version: "0.1.3-exowatt.201",
    date: "2026-10-29",
    upstream: "0.1.3",
    items: [
      "Phi's session-state hand-back no longer repeats the reply above it or shows raw markdown: a question the reply already asks is dropped, and with nothing else to add it shrinks to a one-line status.",
    ],
  },
  {
    version: "0.1.3-exowatt.199",
    date: "2026-10-29",
    upstream: "0.1.3",
    items: [
      "Dictation can now run entirely on your own device: turn it on in Settings \u203a General \u203a Dictation, choose a model (Moonshine Base by default, or multilingual Whisper Large v3 Turbo), and it downloads once and works offline, with no server involved.",
    ],
  },
  {
    version: "0.1.3-exowatt.197",
    date: "2026-10-29",
    upstream: "0.1.3",
    items: [
      "Voice dictation now tells you when transcription fails instead of sitting on \"Transcribing\" and silently going nowhere. Cloud dictation is currently unavailable because the LLM gateway's speech model is rejecting audio on the provider side; you'll see that message rather than a blank composer.",
    ],
  },
  {
    version: "0.1.3-exowatt.195",
    date: "2026-10-27",
    upstream: "0.1.3",
    items: [
      "Updating P3 Code now always restarts into the new version, even if you reopen the app while the update is still installing.",
      "The update button no longer offers provider updates on a machine whose connection can't run them (paired before permissions changed), so it stops failing and goes back to updating P3. Re-pair that machine in Settings › Connections to update its providers from here.",
    ],
  },
  {
    version: "0.1.3-exowatt.193",
    date: "2026-10-27",
    upstream: "0.1.3",
    items: [
      "P3 Code now runs on T3 Code 0.1.3 and its new design: a true-black dark mode, quieter sidebar rows, simpler composer controls, faster reconnects and ⌘K search that finds the right thread first. Phi, the Hub, sidebar sorting and grouping, and thread links work as before.",
      "Settings now opens as a large window over your thread (⌘, from anywhere), and Customize keeps its place in it. The Orchestrator tab and thread-signal switches moved to Settings › Beta, next to the Working section, which says when grouping by project keeps it off.",
      "P3 Code's own panels now match the new design: the Hub is flatter, the Session state card after a Phi turn looks like the plan card, and nested subagent rows and the Orchestrator board use the sidebar's status colors and section headers.",
      "Buttons filled with your P3 accent now use dark text where white was hard to read, and a named or imported theme (Grove, a VS Code theme) keeps its own button color. Customize › Appearance says when a theme is overriding the accent.",
      "Status-light blink (Customize › Appearance › Motion) works again: it sets how fast the sidebar's Working lights pulse, or stops them.",
      "The bottom of the sidebar now shows only the update button. Settings, Usage, Pull requests, What's new and the version moved to a P3 Code menu in the command palette (⌘K, or ⋯ More on a phone) and to Settings › General › About.",
    ],
  },
  {
    version: "0.1.1-exowatt.191",
    date: "2026-10-27",
    upstream: "0.1.1",
    items: [
      "A new thread opens on your theme's own background. The Exowatt clouds artwork is gone, and with it the black (or white) backdrop it painted over themes like Ember; the New-thread sunrise switch left Settings › Customize with it.",
    ],
  },
  {
    version: "0.1.1-exowatt.189",
    date: "2026-10-26",
    upstream: "0.1.1",
    items: [
      "Generated views on the Orchestrator tab look calmer: sections are a plain title with a status dot and a thin line instead of bordered cards with coloured bands, the stats at the top are a single row of numbers, rows use one small icon, and only the main action is outlined.",
    ],
  },
  {
    version: "0.1.1-exowatt.187",
    date: "2026-10-26",
    upstream: "0.1.1",
    items: [
      "The sidebar's sort now applies with the Working shelf on too. Before, the shelf kept its own order, so picking Oldest first or another sort did nothing.",
    ],
  },
  {
    version: "0.1.1-exowatt.185",
    date: "2026-10-26",
    upstream: "0.1.1",
    items: [
      "Thread sorting has a direction now. In the sidebar's sort menu, or in Settings › Customize, pick Oldest first (or Z to A, or Idle first) to flip the list; pinned threads stay on top.",
    ],
  },
  {
    version: "0.1.1-exowatt.183",
    date: "2026-10-26",
    upstream: "0.1.1",
    items: [
      "Customize now lives in Settings as one tab. Its Appearance page holds every look-and-feel choice in one place: themes, contrast and fonts sit next to the P3 accent, new-thread sunrise, status-light blink, sidebar and chat options, and each of those is now findable from the settings search. Pets, MCP, Skills, Plugins and Extensions are tabs along the top of the same page. The Customize button in the sidebar opens it, and old Appearance and Customize links still land there.",
    ],
  },
  {
    version: "0.1.1-exowatt.180",
    date: "2026-10-26",
    upstream: "0.1.1",
    items: [
      "The Agents tab is gone from the sidebar. Its feads Agentwatch and My board feeds are still there for agents through the feads_agentwatch, feads_my_issues and feads_inbox tools.",
    ],
  },
  {
    version: "0.1.1-exowatt.178",
    date: "2026-10-25",
    upstream: "0.1.1",
    items: [
      "Orchestrator tab, generated views v2: cards now stand out on every theme (they used to blend into the background on Ember and other themes whose surface matches the canvas), with solid colored section headers and a clearer type scale. Agents can now build much richer views: grids, tabs, accordions, KPI tiles with trends and sparklines, progress bars and gauges, bar/line/area/donut charts, kanban boards of threads, a week calendar, map pins, galleries with a lightbox, forms that send your answers to a thread, callouts, person cards, code and diff snippets, and one-off sandboxed HTML visuals. Views can bind to live data, so thread rows and counts fill themselves in. The ⋯ menu on thread rows adds Yes and Restart.",
    ],
  },
  {
    version: "0.1.1-exowatt.176",
    date: "2026-10-25",
    upstream: "0.1.1",
    items: [
      "Orchestrator tab, generated views: cards are solid with no borders, and every thread row shows a one-line snippet of what that thread did last. Click a row to peek at its latest signals and last messages and reply from there; the ⋯ menu has Open, Quick reply, Push (finish it), Settle, Snooze, Interrupt and Copy link.",
    ],
  },
  {
    version: "0.1.1-exowatt.174",
    date: "2026-10-24",
    upstream: "0.1.1",
    items: [
      "Orchestrator tab, generated views redesigned: summary tiles on top, an even 2–3 column grid of sections with a colored bar and count shown once per section, compact one-line rows with an icon chip and small buttons, and at most one emoji per row. The board below folds its lowest groups into one-line summaries instead of scrolling.",
    ],
  },
  {
    version: "0.1.1-exowatt.172",
    date: "2026-10-24",
    upstream: "0.1.1",
    items: [
      "Orchestrator tab, new layout: your orchestrator chat at full height on the left in larger type, and on the right the latest generated view (with earlier ones one click away) above a board grouped into Needs you, Errors, Working and Done, with quiet threads folded into one row. Drag the divider to resize. The P3 sidebar folds to an icon rail while you're there, and clicking a thread opens it in a drawer so you can reply without leaving the tab (Esc closes).",
    ],
  },
  {
    version: "0.1.1-exowatt.170",
    date: "2026-10-23",
    upstream: "0.1.1",
    items: [
      "Experimental Orchestrator tab (Customize › Experimental, off by default): chat with your orchestrator thread while a live board shows every other thread working (…), what it needs from you (yellow chips) and how it ended (green Done with one-click Settle, or red Error). Turn on Thread signals for agents so threads can report with t3_signal_emit and the orchestrator can read them all with t3_thread_signals.",
      "With the Orchestrator tab on, agents can answer with small generated interfaces instead of text: schedules, tables, a pick-one card with a yes button, to-do lists with Open and Settle, timelines, link and map cards, and image tiles, in chat (a p3-ui block) or pinned to the tab (t3_ui_render).",
    ],
  },
  {
    version: "0.1.1-exowatt.168",
    date: "2026-10-23",
    upstream: "0.1.1",
    items: [
      "Agentwatch on feads now counts your Codex, Claude, Cursor, Grok, OpenCode and other non-Phi threads as live agent sessions while P3 is connected to feads, not just Phi threads. Set P3_FEADS_PRESENCE=0 on the server to turn this off.",
    ],
  },
  {
    version: "0.1.1-exowatt.164",
    date: "2026-10-20",
    upstream: "0.1.1",
    items: [
      "Messages held after a restart or Stop no longer get stranded once a newer message on the thread completes; they run in order, so the thread can settle.",
    ],
  },
  {
    version: "0.1.1-exowatt.162",
    date: "2026-10-20",
    upstream: "0.1.1",
    items: [
      "When an agent's thread change fails through the P3 threads tools, it now gets the reason (for example, a queued message blocking a settle) instead of a generic dispatch error.",
    ],
  },
  {
    version: "0.1.1-exowatt.160",
    date: "2026-10-19",
    upstream: "0.1.1",
    items: [
      "P3 Code is now based on T3 Code 0.1.1. The sidebar update button can update P3 Code, your coding agents and other machines running the P3 Code app in one click; P3 servers still update only through P3 Code, never from npm.",
    ],
  },
  {
    version: "0.0.46-exowatt.155",
    date: "2026-10-07",
    upstream: "0.0.46",
    items: [
      "Hovering the context-window ring in a Phi thread now shows an estimated cost for the session so far and for the last turn.",
    ],
  },
  {
    version: "0.0.46-exowatt.153",
    date: "2026-10-07",
    upstream: "0.0.46",
    items: [
      "Phi threads start with a much smaller prompt: browser, worktree and thread-launch tools now load only when the agent needs them.",
    ],
  },
  {
    version: "0.0.46-exowatt.146",
    date: "2026-10-07",
    upstream: "0.0.46",
    items: [
      "Phi threads start faster and switch models more cheaply: only core T3 tools load up front, and the agent loads the rest when it needs them.",
    ],
  },
  {
    version: "0.0.46-exowatt.144",
    date: "2026-10-07",
    upstream: "0.0.46",
    items: [
      "Agent replies now link to other P3 threads and pull requests so you can open them directly from the conversation.",
    ],
  },
  {
    version: "0.0.46-exowatt.141",
    date: "2026-10-07",
    upstream: "0.0.46",
    items: [
      "Long Phi threads on large-context models compact in the background at a checkpoint or the end of a run, from about 500k tokens, instead of stopping mid-run to compact at about 227k.",
    ],
  },
  {
    version: "0.0.46-exowatt.139",
    date: "2026-10-07",
    upstream: "0.0.46",
    items: [
      "A clean detached thread worktree now reattaches to its recorded branch before continuing; conflicting or changed Git state stops with a clear recovery message instead.",
    ],
  },
  {
    version: "0.0.46-exowatt.136",
    date: "2026-10-07",
    upstream: "0.0.46",
    items: [
      "Provider startup failures now explain common missing-file, permission, and connection problems without exposing private paths or credentials.",
      "Phi thread titles, icons, commit and PR text, model discovery and session forks no longer start your MCP servers, so they finish faster and stop opening MCP login tabs in the background.",
    ],
  },
  {
    version: "0.0.46-exowatt.132",
    date: "2026-10-07",
    upstream: "0.0.46",
    items: [
      "Switching models in a running Phi thread now takes effect at its next model call, without waiting for the run to finish or starting a new session.",
      "New Phi threads now receive your Feads connection when P3 Code opens outside a login shell, so the Feads MCP is available from the first message.",
    ],
  },
  {
    version: "0.0.46-exowatt.129",
    date: "2026-10-07",
    upstream: "0.0.46",
    items: [
      "Running subagent rows now show how long since their last visible tool call or progress report, so you can spot a quiet helper at a glance.",
    ],
  },
  {
    version: "0.0.46-exowatt.126",
    date: "2026-10-06",
    upstream: "0.0.46",
    items: [
      "Phi subagents now get their own thread, like Claude, Codex and Cursor subagents: they nest under the parent in the sidebar, open from the Hub's Agents list, and show the subagent's task, tool calls and reply.",
    ],
  },
  {
    version: "0.0.46-exowatt.124",
    date: "2026-10-05",
    upstream: "0.0.46",
    items: [
      "Subagents and delegated tasks in the sidebar each get their own icon, picked from the thread's title once it has one, with a small colored dot for its status: blue while working, amber or indigo when it needs you, red if it failed, green when done.",
    ],
  },
  {
    version: "0.0.46-exowatt.121",
    date: "2026-10-05",
    upstream: "0.0.46",
    items: [
      "Compact sidebar density now fits threads on a single line, keeping status, subagents and origin links while moving branch and pull request details to hover.",
    ],
  },
  {
    version: "0.0.46-exowatt.120",
    date: "2026-10-05",
    upstream: "0.0.46",
    items: [
      "Phi's awaiting-human hand-back is passive again: no question banner blocks the composer. The question stays in the header, citations and pastes work, and the sidebar and thread_status show that the thread needs you.",
    ],
  },
  {
    version: "0.0.46-exowatt.117",
    date: "2026-10-05",
    upstream: "0.0.46",
    items: [
      "Phi subagents now appear in the thread's subagent list while running and after they finish.",
      "Sidebar threads with a known parent now show a small via chip that opens the origin thread; directly nested subagents keep the simpler parent-child view.",
      "Dictation is back in the composer: record with the microphone button, then insert the gateway transcription into your draft before sending.",
      "Choose project section order from the sidebar or Customize: recent activity, date created, name, or Manual (drag project headers to reorder). The option appears when Group by project is on.",
      "Restart session is back in the sidebar and thread menus, with confirmation for a running turn; the command palette and shortcut work too.",
      "Shift+Enter now continues a list in the chat composer without moving the caret into text below it.",
      "When Phi hands a question back to you, the regular composer stays available: reply normally, cite the assistant, or paste screenshots without a pending-question form blocking them.",
      "Group by project is back in the sidebar: thread sections have collapsible project headers, keep their order and filters, and remember which projects you folded. Customize controls the sections; Settings → General separately controls whether matching repositories on different environments merge into one project.",
      "Phi's session state is back in the chat: the header shows how the latest turn ended and any question for you, while open items and a feads epic appear in a durable timeline card. Turn off Session-state callouts in Customize to hide the header and timeline callouts without affecting the pending-question banner or saved history.",
    ],
  },
  {
    version: "0.0.46-exowatt.115",
    date: "2026-10-04",
    upstream: "0.0.46",
    items: [
      'Sidebar: the sliders button next to search is back. Sort active threads by last activity (the default), created, name, status or Manual (drag to arrange), and filter to the last 24h / 48h / 7d, this device only, needs me only or hide settled; a dot shows when a filter is on. Subagents and delegated tasks sit under their parent thread behind a "+N" chip that shows when one is running or needs you; click it to see them.',
      "The Hub is back in the right panel (Cmd+Option+H, or + → Hub). For the open thread it shows the agents it started (subagents and delegated tasks, with status, time and model; click one to open it), its task list, what it made (files, code edits, pull requests, commits, links) and what it looked at (pages, searches, MCP tools, files read), plus your MCP connectors. A row's jump button scrolls the chat to the step it came from, and Copy as markdown is in the ··· menu. A thread with no panel tabs yet opens on the Hub; turn that off in the same menu. Imported threads only show what their messages mention, since older P3 builds kept only the messages.",
      'Threads imported from older P3 builds no longer all show as "Waiting" in the sidebar.',
      'Hub: pin, hide and add are back. Hover a row to pin it to the top of Outputs or Sources, or hide it behind "Show N hidden", where you can unhide it. Use + on a section (or Add output… / Add source… in the ··· menu) to add a link, a file path or a note by hand. Pins, hidden rows and added items are saved with the thread, survive restarts, and show up live on your other P3 windows and devices. Agents can pin too, with the new `thread_hub_pin` MCP tool.',
    ],
  },
  {
    version: "0.0.46-exowatt.114",
    date: "2026-10-03",
    upstream: "0.0.46",
    title: "Rebuilt on T3 Code's new orchestrator",
    items: [
      "P3 Code now runs on T3 Code's new orchestrator, and Phi is built on upstream's Pi integration. Phi threads keep their sessions: an existing thread resumes the same Phi session file, a turn that ends waiting on you shows as needing you, and switching a thread's model no longer changes Phi's global default.",
      'Outside agents keep the same P3 MCP tools (`thread_list`, `thread_create`, `thread_forward`, `thread_listen`, `project_list`, …) with a `t3 agent token`; `t3 thread start` and feads "Open as P3 thread" work as before. Thread supervision and thread artifacts tools are gone.',
      'Removed in favour of upstream: the Hub panel, thread icons, the "via" chip and dispatched nesting, supervision, the workspace-state card, the in-thread MCP connect banner, P3 sidebar filters and sort, the agents fleet page (Agentwatch and My Board stay under Agents), Phi Fast mode, the cache indicator, gateway dictation and the new-thread hint cards.',
      "The desktop app now keeps its browser data in a new profile, so client-side preferences and drafts start fresh after this update.",
    ],
  },
  {
    version: "0.0.45-exowatt.130",
    date: "2026-10-07",
    upstream: "0.0.45",
    items: [
      "New threads now start with the Hub collapsed, leaving more room for chat; your saved preference to open the Hub automatically still applies.",
    ],
  },
  {
    version: "0.0.45-exowatt.112",
    date: "2026-10-03",
    upstream: "0.0.45",
    items: [
      "P3 Code is now based on T3 Code 0.0.45. New from upstream: back and forward with Cmd+[ and Cmd+], restart the agent session from Cmd+K to load new skills, one-click provider updates on every machine, threads without a project, a chat width setting, undo for settle/snooze/archive (Cmd+Z), shell commands from chat, and pull request files you can mark as viewed. Where upstream now covers a P3 feature (history navigation, the restart-session command, the theme picker), P3 uses upstream's version.",
      "Phi models that support Fast now offer Standard/Fast in the model traits picker, with the same lightning indicator as Codex. Switching to a model without Fast returns the session to Standard.",
    ],
  },
  {
    version: "0.0.42-exowatt.107",
    date: "2026-09-29",
    upstream: "0.0.42",
    items: [
      "Threads can be copied as canonical Markdown links that open in P3, links pasted from a local P3 web server open in the same window, and browser back/forward navigation now works for thread and pane views (including mouse buttons 3 and 4 in desktop browsers).",
    ],
  },
  {
    version: "0.0.42-exowatt.105",
    date: "2026-09-28",
    upstream: "0.0.42",
    items: [
      "P3 tools in Phi threads keep working after a P3 restart or a long idle stretch; if the credential is ever rejected, the agent now tells you to use Restart session.",
      "A project's default model can be changed in two more places: the Default model on the new-thread screen's Project settings card is now a picker (the open draft follows the new default unless you already chose a model in it), and Settings › Project gained the same New threads rows General shows at project scope (model, permissions and workspace), so the card's Edit link lands on a page that can edit them.",
    ],
  },
  {
    version: "0.0.42-exowatt.101",
    date: "2026-09-25",
    upstream: "0.0.42",
    items: [
      "The Hub has a calmer, theme-coloured redesign. Each section is its own card with an icon tinted in your theme's colour, and the description paragraphs moved into the title's tooltip. Tasks show a progress bar with the current step highlighted, and finished steps fold away. Subagents sit right under Tasks and only appear once the thread has spawned one. Rows are roomier and no longer repeat the filename or host. Connectors is a single quiet line that leaves signed-out servers out of the count.",
    ],
  },
  {
    version: "0.0.42-exowatt.100",
    date: "2026-09-25",
    upstream: "0.0.42",
    items: [
      "Sidebar: the sort menu, the filter menu and the filter-by-project folder icon are now one control (the sliders icon next to the search field). Pick the project in scope, thread and project sort, the activity window and the device / needs-me / settled filters all in one place; right-click a project in the list for its settings, and Reset clears the project scope along with the filters.",
    ],
  },
  {
    version: "0.0.42-exowatt.97",
    date: "2026-09-24",
    upstream: "0.0.42",
    items: [
      "Replies now stream in live, token by token, by default. The old default held text back until a paragraph was finished, so long answers looked stuck. Settings › Response streaming still offers the paragraph and wait-for-full-response modes, and the “worse experience” warning when picking token streaming is gone.",
      "New-thread screen › Project settings: the default model now shows its name on one line with the harness (“via Claude”) on a small line beneath, instead of the two fighting for space and wrapping or losing their gap on narrower panes.",
    ],
  },
  {
    version: "0.0.42-exowatt.95",
    date: "2026-09-24",
    upstream: "0.0.42",
    items: [
      "The new-thread screen lays out correctly at every window size: headline, composer, Project settings and Shortcuts are centered as one group, the Shortcuts card moves beside the composer whenever the chat pane itself is wide enough (sidebar and right panel counted, not just the window), and a short window scrolls instead of cutting the cards off.",
    ],
  },
  {
    version: "0.0.42-exowatt.94",
    date: "2026-09-24",
    upstream: "0.0.42",
    items: [
      "The MCP sign-in banner above the composer only appears when the agent actually hits a connector that needs a login during the thread, and it lists just those. A new thread no longer opens onto a stack of Connect buttons for every signed-out claude.ai connector.",
      "Hub Connectors is folded by default: the header says “N connected · M signed out” and only a connector that failed in this thread is shown on its own. Open the section for the full list.",
      "Each Hub section (Tasks, Outputs, Sources, Subagents, Connectors) now has an icon and a one-line description of what it holds.",
    ],
  },
  {
    version: "0.0.42-exowatt.92",
    date: "2026-09-23",
    upstream: "0.0.42",
    items: [
      '"Restart session" no longer disappears from the thread menus and the command palette when a thread has no live session: the menu item is shown disabled with a hint, and the palette entry explains that the next message already starts fresh, so it is findable right after a P3 restart or a phi upgrade.',
    ],
  },
  {
    version: "0.0.42-exowatt.90",
    date: "2026-09-23",
    upstream: "0.0.42",
    items: ["The Hub’s Outputs section and copied summary no longer include code files."],
  },
  {
    version: "0.0.42-exowatt.89",
    date: "2026-09-23",
    upstream: "0.0.42",
    items: [
      "The server-side message queue is retired. Sending while the agent works uses the native queue again: Enter queues the message (or steers, per Settings → Follow-up behavior), and it goes out when the turn ends.",
      "Cmd+Enter (Ctrl+Enter) while a turn runs now stops it and sends your message, on every harness. The delivery menu keeps Send now for steering without stopping.",
    ],
  },
  {
    version: "0.0.42-exowatt.88",
    date: "2026-09-22",
    upstream: "0.0.42",
    items: [
      "Hub reordered: Tasks at the top, then Outputs and Sources, then Subagents, with Connectors last. Sections breathe more.",
      "Hub Subagents now lists finished agents too, dimmed with their run time, so a fleet stays visible after it completes; the duplicate Sources › Subagents group is gone.",
      "Hub Connectors folds a long needs-sign-in list behind the first three rows instead of filling the panel.",
    ],
  },
  {
    version: "0.0.42-exowatt.86",
    date: "2026-09-22",
    upstream: "0.0.42",
    items: [
      "Agents are now told about the Hub: every harness gets a short standing instruction to keep a live task list for multi-step work and to hand separable chunks to subagents, so the Hub's task stack and Subagents section actually fill in instead of staying empty.",
    ],
  },
  {
    version: "0.0.42-exowatt.84",
    date: "2026-09-22",
    upstream: "0.0.42",
    items: [
      "Claude Code threads get their task list back: Claude Code 2.1 hides its TaskCreate/TaskUpdate tools unless asked, so P3 now asks. The Hub's task stack fills in as a Claude thread plans and checks items off.",
    ],
  },
  {
    version: "0.0.42-exowatt.83",
    date: "2026-09-22",
    upstream: "0.0.42",
    items: [
      "The thread Hub is reordered: Subagents first (with a line saying when none are running), then the task stack, then outputs and sources, with Connectors moved to the bottom.",
    ],
  },
  {
    version: "0.0.42-exowatt.82",
    date: "2026-09-22",
    upstream: "0.0.42",
    items: [
      'Closing the "needs sign-in" MCP notice above the composer now hides it in every thread with the same servers pending, not just the one you closed it in. It comes back when a new server needs a login or a tool fails on auth mid-thread.',
      "The served model and prompt-cache figures moved out of the composer footer and into the context-window ring's hover card, so the footer is back to one control.",
    ],
  },
  {
    version: "0.0.42-exowatt.80",
    date: "2026-09-21",
    upstream: "0.0.42",
    items: [
      '"Restart session" now works on a thread whose turn is still running: it asks for confirmation, then interrupts the turn and stops the provider process so the next message starts fresh. It is the escape hatch for a session that is wedged but still shows as running. "Restart all phi sessions" still skips running turns.',
    ],
  },
  {
    version: "0.0.42-exowatt.78",
    date: "2026-09-21",
    upstream: "0.0.42",
    items: [
      'When a thread\'s harness reports an MCP server without a working credential (Claude Code at session start or when a tool answers "needs you to sign in again", Codex from its app-server, Phi from `phi mcp status`), the composer shows a "needs sign-in" notice with a Connect button per server that runs the harness\'s own login (`claude mcp login`, `codex mcp login`, `phi mcp login`), a link to Customize › MCP, and a Restart session button once a login went through so the thread can use it.',
      "Customize › MCP now shows Codex's servers with their credential state from `codex mcp list --json` and a Connect button for the ones that need an OAuth login; the `harness_mcp_status` and `harness_mcp_connect` agent tools cover Codex too.",
    ],
  },
  {
    version: "0.0.42-exowatt.75",
    date: "2026-09-21",
    upstream: "0.0.42",
    items: [
      "The new-thread screen shows its sunrise clouds again (the 0.0.42 base had started painting over them), and the orientation hints under the composer are now two proper cards with headers: Project settings below the prompt, and a Shortcuts list beside it on wide windows (under it on narrow ones).",
    ],
  },
  {
    version: "0.0.42-exowatt.73",
    date: "2026-09-20",
    upstream: "0.0.42",
    items: [
      'Threads gained a "Restart session" action (thread menu, command palette, `thread.restartSession` keybinding) that stops the provider process so the next message starts on the currently installed harness, useful right after upgrading phi. A global "Restart all phi sessions" action in the command palette and Settings → Providers → Advanced does the same for every idle Phi session at once, skipping running turns.',
    ],
  },
  {
    version: "0.0.42-exowatt.72",
    date: "2026-09-19",
    upstream: "0.0.42",
    items: [
      "Threads you have settled no longer nag outside P3: the `thread_list` MCP tool now reports whether each thread is settled, and can leave the settled ones out entirely, so a Stream Deck key or other external display only shows what you still have to look at.",
      "A filter button next to the sidebar's sort button narrows the thread list to a time window (last 24 hours, 48 hours, or 7 days), to this device only, to threads waiting on you, or hides the Settled shelf; the button shows a dot while any filter is on, the menu has a Reset, and the thread you have open is never hidden.",
      'Using "Stop and send" on a queued message no longer leaves the thread\'s message queue silently paused: later messages are sent when the running turn ends instead of sitting in the queue forever.',
    ],
  },
  {
    version: "0.0.42-exowatt.71",
    date: "2026-09-19",
    upstream: "0.0.42",
    items: [
      "External control surfaces (a Stream Deck key, a notification action) can now bring a thread on screen through the new `thread_focus` MCP tool; P3 navigates straight to it instead of only pinning it.",
    ],
  },
  {
    version: "0.0.42-exowatt.70",
    date: "2026-09-19",
    upstream: "0.0.42",
    items: [
      "SSH connections to Exowatt remotes now start reliably on Node 22 hosts instead of failing before the remote server comes online.",
    ],
  },
  {
    version: "0.0.40-exowatt.66",
    date: "2026-09-17",
    upstream: "0.0.40",
    items: [
      "Thread search now finds phrases in titles, user messages, and assistant replies, including multi-word searches that span line breaks and repeated or Unicode whitespace.",
      "P3 thread sweeps can filter strictly after an ISO timestamp; use the server read time as the next boundary only after a complete page, and retry truncated pages with a larger limit. Thread summaries can also be fetched in atomic batches of up to 20 threads.",
      "Use the microphone button in the composer to dictate through Exowatt's AWS-hosted gateway; transcripts are inserted as editable drafts and never sent to the agent automatically.",
      "Changing a thread's model after its provider session has stopped now saves the choice for the next session without showing a misleading failure.",
    ],
  },
  {
    version: "0.0.40-exowatt.63",
    date: "2026-09-16",
    upstream: "0.0.40",
    items: [
      "When a Phi turn hands control back to you, the composer stays a normal composer: paste screenshots or attachments, see queued messages, and send your next turn without an answer form taking over.",
      "Sidebar relationship chips are now compact glyphs (↖ means an origin, ↳ N means dispatched threads), so long steward titles keep their space; hover for details. Customize → Sidebar can also nest visible dispatched threads under their origin, with collapsible parents that roll up needs-you and running status.",
      "The relay Role is gone; coordinate other threads from any ordinary thread.",
    ],
  },
  {
    version: "0.0.40-exowatt.62",
    date: "2026-09-15",
    upstream: "0.0.40",
    items: [
      "If you updated to .60 and still did not see the context-window ring: upstream's off switch had been saved to disk for everyone, so the new default never applied. This build ignores that stale value; the ring shows for Claude, Codex, and Phi, and Settings → General → Context window indicator is the only way to hide it.",
      "P3's general thread and project MCP tools now use the Threads toolkit name; the public thread_* and project_* tools stay unchanged.",
      "Sidebar rows now show where a thread came from (via <steward thread>) and how many threads it dispatched (↳ N); hover for the list with jump links.",
      "Customize → MCP can now add FluxBots to a harness with a personal FluxBots token.",
      "Any bead in /agents → My board now has an “Open as thread” button: pick a project and P3 starts a thread whose first message is a brief built from the bead itself (its description, acceptance criteria, design, recent comments, labels and dashboard link) and tells the agent to keep the bead honest. The bead gets a comment back naming the new thread; if feads refuses that, you get a toast and the thread still opens anyway.",
    ],
  },
  {
    version: "0.0.40-exowatt.60",
    date: "2026-09-14",
    upstream: "0.0.40",
    items: [
      "The context-window ring is on by default for every provider: a small circle next to the send button (and the Phi model/cache chip) fills as Claude, Codex, or Phi use up the window; hover for the numbers and the Compact button. Turn it off under Settings → Chat if you prefer the old quiet footer.",
    ],
  },
  {
    version: "0.0.40-exowatt.59",
    date: "2026-09-14",
    upstream: "0.0.40",
    items: [
      'Phi threads now show, at the bottom right of the composer, the model that actually answered and how much of the last prompt came from the cache (for example "claude-fable-5-1 · 94% cached"). It turns amber when the gateway served a different model than the one you picked. Hover for the requested vs served model, the last request\'s cached / written / uncached split, and the session average. The context-window ring next to it now works for Phi threads too; it stays opt-in under Settings → Chat, while the model and cache readout is always on.',
    ],
  },
  {
    version: "0.0.40-exowatt.57",
    date: "2026-09-14",
    upstream: "0.0.40",
    items: [
      "Agents coordinating other threads now write a proper brief for the thread they hand work to instead of copying your message word for word; the Command Center relay still passes your words through unchanged.",
    ],
  },
  {
    version: "0.0.40-exowatt.55",
    date: "2026-09-13",
    upstream: "0.0.40",
    items: [
      "Follow-ups on long Phi threads no longer fail with a 30-second timeout while Phi compacts its context before replying; you see the compaction instead.",
    ],
  },
  {
    version: "0.0.40-exowatt.54",
    date: "2026-09-13",
    upstream: "0.0.40",
    items: [
      "The release pipeline now pushes its own changelog and rebase commits to exowatt/main again; this entry confirms the path works end to end.",
    ],
  },
  {
    version: "0.0.40-exowatt.53",
    date: "2026-09-13",
    upstream: "0.0.40",
    items: [
      "What's new now gets one entry per release: the release pipeline stamps the pending entry with its version and date, so the newest entry is always the build you just installed. Releases 29 through 52, which had been merged into a single ever-changing entry, are split back out.",
    ],
  },
  {
    version: "0.0.40-exowatt.52",
    date: "2026-09-12",
    upstream: "0.0.40",
    title: "Upstream 0.0.40 base",
    items: ["Rebased on T3 Code 0.0.40."],
  },
  {
    version: "0.0.38-exowatt.51",
    date: "2026-09-12",
    upstream: "0.0.38",
    title: "Session state and model routing",
    items: [
      "Phi threads now show a Session state card after each reply, including decisions needed from you, open items, and the related Feads epic. The latest state stays in the header, and answering a question starts the next turn.",
      "Phi threads no longer hide which model actually answered. When Phi reroutes itself (a refusal, or a gateway error), the work log names the model that took over and why, and your next message puts your choice back, so one reroute never quietly redefines the session. The thinking level now travels with the model, so switching models no longer sends a level the new model rejects, and a failed request names both the model you asked for and the one that served it.",
    ],
  },
  {
    version: "0.0.38-exowatt.48",
    date: "2026-09-10",
    upstream: "0.0.38",
    title: "Queue composition",
    items: [
      "Queued messages now appear immediately in a compact strip above the composer, including for Phi. Expand it to edit, reorder, or send a message, or choose Add and keep typing. Saving one message frees the composer so you can queue several follow-ups, including while paused. Queue controls now stay enabled while connected.",
    ],
  },
  {
    version: "0.0.38-exowatt.44",
    date: "2026-09-09",
    upstream: "0.0.38",
    title: "Persistent message queue",
    items: [
      "Messages sent while an agent works stay in a visible queue. Edit, reorder, remove, pause, or send them immediately; Phi shows when a message has actually entered its conversation, and keeps failed deliveries available to retry. The queue stays with the thread across reconnects and devices.",
    ],
  },
  {
    version: "0.0.38-exowatt.36",
    date: "2026-09-05",
    upstream: "0.0.38",
    title: "Pets",
    items: [
      "Pets: Romeo now keeps you company while your agent works. Open Customize → Pets to change his size, turn him off, or import another pet.",
    ],
  },
  {
    version: "0.0.38-exowatt.32",
    date: "2026-09-04",
    upstream: "0.0.38",
    title: "Feads Agentwatch and My board",
    items: [
      "Customize \u203a MCP opens with Exowatt connectors: P3 itself, the feads board, and daily team activity, each with an Add to Phi / Claude Code / Cursor button. Adding P3 mints its own agent token for you, feads asks for yours once, and both are written as an Authorization header next to the URL. Codex and Grok keep their MCP servers in a file with nowhere to put that header, so P3 says so there instead of leaving a connector that cannot sign in.",
      "Settings → Integrations has a feads card: paste the agent token feads issued you, pick the server and an optional default board, and press Test to see which actor feads knows you as. The token stays in the server's secret store and is never sent back to the app; a headless server can set P3_FEADS_TOKEN (and P3_FEADS_URL, P3_FEADS_BOARD) instead. This is the groundwork for Agentwatch and your own board on the Agents page.",
      "Agents opens with Agentwatch from feads: one line per person or agent active on the board, the beads they hold (click one to open it in the feads dashboard), how long since they were last seen, their flare, and how many P3 sessions and subagents they are running; everyone registered but idle folds into a single footer line. Each section of the page collapses and remembers it. Until feads opens Agentwatch to agents the section says so in one sentence.",
      "Under Agentwatch, My board is your own slice of feads: In progress lists the beads you hold, stalest first with how long since each was touched; Needs me lists the mentions, assignments, comments on your beads and finished dependencies waiting on you, each with its snippet and an Ack button that clears it in feads on the spot (the row comes back with a note if feads refuses). Rows open the bead in the feads dashboard.",
    ],
  },
  {
    version: "0.0.38-exowatt.31",
    date: "2026-09-04",
    upstream: "0.0.38",
    items: [
      "Coding agents connected with a `t3 agent token` credential now see only the tools they can actually call. The browser-preview tools that need an in-app agent session no longer appear in their tool list, so Cursor and Claude Code stop trying them.",
    ],
  },
  {
    version: "0.0.38-exowatt.30",
    date: "2026-09-04",
    upstream: "0.0.38",
    title: "The Command Center is gone",
    items: [
      "The Command Center page and its right-hand rail are removed, one release after they shipped: they repeated what the sidebar already shows. Agents is the flat list of agents across threads again. Next up, in small steps: the sidebar itself will say which threads need you and let you act from there, and any thread can be made the main thread that listens to the others and settles them.",
      "Nothing underneath is lost. The relay role on Phi models, the thread_* tools it uses, listeners, the keep-alive watchdog, who-dispatched-what, and the one-line digest and work-log rows in a relay thread's chat all stay; only the page around them is gone.",
    ],
  },
  {
    version: "0.0.38-exowatt.29",
    date: "2026-09-04",
    upstream: "0.0.38",
    title: "Headless Phi threads",
    items: [
      "Automation can create a real sidebar thread with `t3 thread start`, select its model and thinking level, and safely resume an exact existing Phi session without editing P3's database.",
    ],
  },
  {
    version: "0.0.38-exowatt.28",
    date: "2026-09-04",
    upstream: "0.0.38",
    title: "The Command Center",
    items: [
      "Agents now opens to the Command Center: one relay thread you talk to, with every connected agent and its subagents in a quiet rail on the right. The flat fleet list is still one click away behind the view toggle.",
      "The relay passes your words on; it does not plan, think, or answer for you. Pick Command Center relay under the model's Role to start one (thinking is forced off), then tell it what to hand to which thread or what new work to start.",
      "Route-to, next to the composer: send a message to every connected thread, one of them, or a new thread. The route travels with the message and shows under your bubble as a caption; the receiving thread's message says which relay it came via.",
      "Listeners that wake you: after forwarding or starting work, the relay attaches a listener to each thread that stays put until that thread finishes, needs you, or fails, then reports one line back into your chat. No more asking how it is going.",
      "Needs-you inbox: threads waiting on an approval or a question surface at the top of the rail with exactly what they asked; answer there or through the relay and it goes straight to the thread.",
      "Keep alive: a quiet server-side watchdog on any thread you ask for. It resumes a thread idle more than 10 minutes with an unfinished plan, restarts a crashed session once, and holds after three failures on the same step, telling you only when something is wrong. Per-thread duties (idle threshold, crash restart, hold-after, release a hold) are in the rail.",
      "Every agent card says who dispatched it, who is watching it, and when it was last handed a message; the relay's chat shows its own work as dashed one-line notes.",
      "When Phi ends a turn waiting on your decision, the thread shows that question as pending input and is flagged as needing you; your answer goes to Phi as the next message, and any other message clears it. Needs a Phi build that records its end-of-turn state.",
      "Phi's animated status text stays transient instead of filling the conversation with thousands of warning rows while a subagent runs.",
    ],
  },
  {
    version: "0.0.38-exowatt.24",
    date: "2026-09-03",
    upstream: "0.0.38",
    title: "What's new, in the app",
    items: [
      "This page. The sidebar footer's Pull Requests and Logs buttons are replaced by What's new, which lists what each P3 Code release changed. Pull requests are still on the /pull-requests page and via the command palette; the log folder is still one palette command (\"Logs\") or Settings → Diagnostics away.",
    ],
  },
  {
    version: "0.0.38-exowatt.23",
    date: "2026-09-03",
    upstream: "0.0.38",
    title: "Know which model you are really on",
    items: [
      "Phi model errors show up in chat with the gateway's full message instead of an empty bubble, and a turn that dies on one is marked failed rather than completed.",
      '"Model downgraded" notice whenever the gateway serves a different model than the one you picked (once per turn), plus a notice when the model changes between turns.',
      "Runtime warnings and errors are no longer cut at 180 characters: rows expand to the full text and the thread error banner has a Show full error toggle.",
      "Click any row in the Agents panel to open a transcript modal with the subagent's status, model, usage and every step, updating live.",
      "The Phi update check reads the Forca internal versions feed and upgrades with phi update --self; exo.N builds compare correctly, so you see the update toast when Forca has a newer phi.",
    ],
  },
  {
    version: "0.0.38-exowatt.21",
    date: "2026-09-02",
    upstream: "0.0.38",
    items: [
      "Rebased on T3 Code 0.0.38.",
      'Phi subagent rows finish when their results message (or a lost notice) lands instead of staying on "thinking" forever.',
    ],
  },
  {
    version: "0.0.37-exowatt.20",
    date: "2026-09-02",
    upstream: "0.0.37",
    items: [
      "Unknown Phi RPC record types are ignored instead of killing the session, so new phi releases and extensions cannot desync a thread.",
    ],
  },
  {
    version: "0.0.37-exowatt.19",
    date: "2026-09-02",
    upstream: "0.0.37",
    items: ["The new-thread screen's clouds are a designed vector instead of a raster image."],
  },
  {
    version: "0.0.37-exowatt.18",
    date: "2026-09-02",
    upstream: "0.0.37",
    title: "Cursor-style sidebar and the Dev launcher",
    items: [
      "Cursor-style sidebar top navigation with a sort and filter header; the default sidebar is the only sidebar.",
      "Threads group by project, with a compact density option, and every thread gets its own Luna-selected icon.",
      "Customize rail: manage MCP servers, skills, plugins and extensions for your harnesses in one place.",
      "Phi subagents appear as P3 tasks, so the Agents panel shows them alongside other harnesses.",
      "Sidebar Logs button that reveals the app log directory.",
      "P3 Code Dev: a launcher that runs the live worktree with hot reload alongside the production app, in a distinct blueprint theme.",
      "Appearance mode is the only theme setting; upstream's thread pin shortcut is back.",
      "The app recovers from stale renderer chunks after an update instead of showing a blank window.",
      "Remote P3 servers are loosely coupled to the desktop version, so a slightly older server on an SSH host still connects.",
      "New-thread artwork runs edge to edge, with a softer sunrise and clouds anchored in the lower corner.",
    ],
  },
  {
    version: "0.0.37-exowatt.15",
    date: "2026-09-01",
    upstream: "0.0.37",
    items: [
      "The Agents fleet page uses the same status light as the sidebar.",
      "One-click stop of the stock T3 service on SSH remotes when installing the P3 server.",
    ],
  },
  {
    version: "0.0.37-exowatt.14",
    date: "2026-09-01",
    upstream: "0.0.37",
    title: "Agents fleet and Phi usage",
    items: [
      "Agents fleet page: every subagent across every thread, filterable by status, project and harness.",
      "Phi usage reporting on the Usage page.",
      "Build versions (T3 and P3) in the sidebar footer; click to copy.",
      "Fixed navigation sits above the project list.",
      "Homebrew updater operations are scoped to the P3 cask, and P3 server builds refuse the stock t3 self-update.",
    ],
  },
  {
    version: "0.0.37-exowatt.13",
    date: "2026-09-01",
    upstream: "0.0.37",
    items: [
      "Run the P3 server, with Phi, on SSH remote hosts.",
      "Customize workspace.",
      "Live icon status lights on sidebar threads.",
      "Release versions are stamped into desktop builds.",
    ],
  },
  {
    version: "0.0.37-exowatt.12",
    date: "2026-09-01",
    upstream: "0.0.37",
    items: [
      "Open Settings keyboard shortcut.",
      "Updates stage in the background and apply with a one-click restart.",
      "Agent status lights render in the Agents panel, and Phi status text is stripped of terminal escape codes.",
      "Sidebar thread sorting is persisted.",
    ],
  },
  {
    version: "0.0.37-exowatt.10",
    date: "2026-09-01",
    upstream: "0.0.37",
    items: ["Native one-click P3 updater."],
  },
  {
    version: "0.0.37-exowatt.8",
    date: "2026-09-01",
    upstream: "0.0.37",
    items: ["Faster desktop release pipeline (DMG-only packaging)."],
  },
  {
    version: "0.0.37-exowatt.7",
    date: "2026-09-01",
    upstream: "0.0.37",
    items: [
      "Sunrise treatment on new threads.",
      "Visible agent status indicators, and semantic icon selection for direct subagents.",
    ],
  },
  {
    version: "0.0.37-exowatt.6",
    date: "2026-09-01",
    upstream: "0.0.37",
    title: "Phi becomes the default harness",
    items: [
      "Phi is the default P3 harness, through a native provider adapter with a hardened RPC boundary; thread titles and other text generation also run on Phi.",
      "P3 has its own app identity, separate from T3 Code.",
    ],
  },
  {
    version: "0.0.37-exowatt.4",
    date: "2026-09-01",
    upstream: "0.0.37",
    items: [
      "P3 Code UI branding throughout the app.",
      "Native Phi JSONL transport.",
      "Direct subagents pick an icon from an allowlist, and the choice is persisted.",
    ],
  },
  {
    version: "0.0.37-exowatt.3",
    date: "2026-09-01",
    upstream: "0.0.37",
    items: ["The P3 sunrise app icon."],
  },
  {
    version: "0.0.37-exowatt.1",
    date: "2026-09-01",
    upstream: "0.0.37",
    items: ["Rebranded to P3 Code, with a Flora-generated macOS icon."],
  },
  {
    version: "0.0.37-exowatt.0",
    date: "2026-09-01",
    upstream: "0.0.37",
    title: "First P3 Code release",
    items: [
      "Exowatt's internal distribution of T3 Code: upstream stable plus an ordered patch stack, built and released by the exowatt-release pipeline and installed through the Exowatt Homebrew tap.",
      "In-app auto-update is disabled; updates ship through the tap.",
    ],
  },
];

export interface ExowattChangelogEntryView {
  readonly release: ExowattChangelogRelease;
  /** `next` resolved to a version label, or `Unreleased` while no build carries it. */
  readonly versionLabel: string;
  /** `exowatt.23` style short label for the heading. */
  readonly buildLabel: string;
  /** This entry describes the running build. */
  readonly current: boolean;
  /** The `next` entry while no released build carries it. */
  readonly unreleased: boolean;
  /** First entry on a new upstream base, relative to the (older) entry below it. */
  readonly upstreamBump: boolean;
}

export function normalizeExowattVersion(version: string): string {
  return version.trim().replace(/^v/u, "");
}

/** `0.0.38-exowatt.23` → `[0, 0, 38, 23]`; a version without the suffix sorts before every exowatt build of that upstream. */
export function parseExowattVersion(version: string): ReadonlyArray<number> | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-exowatt\.(\d+))?/u.exec(normalizeExowattVersion(version));
  if (!match) return null;
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    match[4] === undefined ? -1 : Number(match[4]),
  ];
}

export function compareExowattVersions(a: string, b: string): number {
  const left = parseExowattVersion(a);
  const right = parseExowattVersion(b);
  if (!left || !right) return 0;
  for (let index = 0; index < 4; index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

export function exowattBuildLabel(version: string): string {
  const normalized = normalizeExowattVersion(version);
  const suffix = /-exowatt\.(\d+)$/u.exec(normalized)?.[1];
  return suffix === undefined ? normalized : `exowatt.${suffix}`;
}

export function formatExowattChangelogDate(date: string | undefined): string | null {
  if (!date) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Resolve the feed for the running build: which entry is current, and what the
 * `next` entry should be called. A dev build never claims a numbered release.
 */
export function resolveExowattChangelogView(
  releases: ReadonlyArray<ExowattChangelogRelease>,
  appVersion: string,
  isDevBuild: boolean,
): ReadonlyArray<ExowattChangelogEntryView> {
  const runningVersion = isDevBuild ? null : normalizeExowattVersion(appVersion);
  const latestNumbered = releases.find(
    (release) => release.version !== EXOWATT_CHANGELOG_NEXT_VERSION,
  );
  const runningIsNewerThanLatest =
    runningVersion !== null &&
    parseExowattVersion(runningVersion) !== null &&
    (latestNumbered === undefined ||
      compareExowattVersions(runningVersion, latestNumbered.version) > 0);

  const visibleReleases = releases.filter(
    (release) => release.version !== EXOWATT_CHANGELOG_NEXT_VERSION || release.items.length > 0,
  );
  return visibleReleases.map((release, index) => {
    const isNext = release.version === EXOWATT_CHANGELOG_NEXT_VERSION;
    const resolvedVersion =
      isNext && runningIsNewerThanLatest && runningVersion !== null ? runningVersion : null;
    const versionLabel = isNext
      ? (resolvedVersion ?? "Unreleased")
      : normalizeExowattVersion(release.version);
    const current =
      runningVersion !== null &&
      (isNext
        ? resolvedVersion !== null
        : compareExowattVersions(release.version, runningVersion) === 0);
    const previous = visibleReleases[index + 1];
    return {
      release,
      versionLabel,
      buildLabel: isNext && resolvedVersion === null ? "Next" : exowattBuildLabel(versionLabel),
      current,
      unreleased: isNext && resolvedVersion === null,
      upstreamBump: previous !== undefined && previous.upstream !== release.upstream,
    };
  });
}
