# Differences from SillyTavern

Both projects share SillyTavern-compatible formats and cover much of the same ground. This page shows where their
behavior or design actually diverges.

| Area                               | SillyTavern                                                                                                                                                                                     | Little Tavern                                                                                                                                                                                                                         |
|------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Profiles                           | Single local user by default; multi-user accounts are an opt-in mode created from an admin panel                                                                                                | Profile picker from first run; optional passwords, hidden profiles with Other login, last-login ordering, admin toggle for allowing new profiles                                                                                      |
| Prompt layout                      | Prompt manager, formatting templates, lorebooks, notes, reasoning, and group prompts live in separate panels                                                                                    | One ordered block layout per builder covers all prompt inputs for chat and text completion, with a pre-send request preview                                                                                                           |
| LLM routing                        | Uses the active chat model for auxiliary calls with some limited ways to configure models per-extension                                                                                         | Every job type (chat, compaction, suggestions, image prompts) maps to its own connection and model specified in settings                                                                                                              |
| Token counting                     | Selected tokenizer or a simple bytes-per-token fallback                                                                                                                                         | Calibrated offline estimator for scripts, code, and model families, plus exact counts via the routed backend; click approximate field counts to refine                                                                                |
| Extensions                         | Browser extensions and server plugins are separate systems; many features stay in core UI; built-ins include vectors, TTS, translation, regex, expressions                                      | Nearly everything beyond chat core is an optional extension; one manifest can add UI, server routes, LLM backends, image providers, settings, and shortcuts                                                                           |
| Tools                              | Bundled image-generation tool, extension tool API, and runtime custom tools via STscript `/tools-register`                                                                                      | Tons of bundled tools (see below); MCP support; inline or function-call modes; global and per-character enabling/disabling for every tool                                                                                             |
| Chat performance                   | All rendered messages stay in the DOM, so UI slows as chats grow; whole chat saved each time and stale saves require typing OVERWRITE then reloading                                            | Virtualized list stays fast; only changed messages saved, and save conflicts open an in-page banner                                                                                                                                   |
| Chat format                        | JSONL chat files storing SillyTavern message fields directly                                                                                                                                    | JSONL with structured rounds, text and reasoning segments, swipes, tools, and images; SillyTavern JSONL is converted on import and export                                                                                             |
| Chat convenience                   | Permanent deletes with chat backups; deleting a message asks for confirmation and then it's lost                                                                                                | Instead of deleting the chat, places it into a read-only archive with restore; no confirmation for destructive actions and undo/redo instead                                                                                          |
| Chat search                        | Search filters chat files with a last-message preview                                                                                                                                           | Search shows matching snippets and jumps to the hit                                                                                                                                                                                   |
| Group chats                        | Separate group chats; members can be disabled; one member replies at a time, separate request for each; rebuilds the prompt per speaker when switching characters, breaking the KV cache prefix | Group is a chat owned by one character; freely add or remove members at any time; model's reply switches speakers inline with `<speaker>` tags or the speaker tool; sends same context/history every time so KV cache works           |
| Context compaction                 | Summarize extension keeps an editable summary in its own panel and injects it into the prompt; normal token budgeting still drops oldest messages from the prompt as context fills              | Visible, editable, dismissible Context Summary message in the chat; covered messages stay in chat, are hidden from the model, but remain searchable by model tools, and return if the summary is removed                              |
| Image generation                   | Bundled Image Generation extension with one active configuration, many providers, prompt modes, character prefixes, auto and interactive generation, and image tools                            | Providers are extensions with named connections and profiles; profiles hold prompt prefix/suffix, parameters, aspect lock, and per-request limits; image prompt generation uses its own request type                                  |
| Text completion instruct templates | Selected by regex or model mapping; templates can be imported, exported, and restored; reasoning markers live in separate reasoning templates                                                   | Templates can probe the configured backend to derive stop sequences and reasoning markers, have a per-template past-reasoning option, and render with live preview using the same context builder as chat                             |
| Settings                           | Spread across multiple drawers and extension panels; search only highlights visible text; sidebar controls are fixed                                                                            | Centralized in Settings with search that filters core and extension fields; any setting can be pinned to Quick settings with inline controls                                                                                          |
| Editing                            | Setting/character/format changes are applied immediately; tool calls are recorded as system details and not exposed to user                                                                     | Apply/Revert all changes, word-level character diffs with per-block revert for character editor, editable tool calls and results                                                                                                      |
| Controls                           | Keyboard shortcuts are fixed; message action buttons can't be configured                                                                                                                        | Remappable shortcuts, configurable message buttons (where to place, in what order)                                                                                                                                                    |
| Personas                           | Separate personas                                                                                                                                                                               | Cards can act directly as personas                                                                                                                                                                                                    |
| Character editing                  | Baseline                                                                                                                                                                                        | AI Edit extension lets you ask the model to make any edits you like to cards; Emotions extension batch-generates missing portraits from a base portrait; tools for quick editing prose style in cards (`*this*` into `this` and back) |
| Prompt diagnostics                 | Itemized prompt popup with category token counts and raw prompt diff from the previous message; provider cache settings but no cache-break reporting                                            | Per-message Context tab with prompt and response token maps, cached versus uncached tokens, tools, images, reasoning, usage and timing, role-colored raw text prompts, and Cache alert line-diffs when a cached prefix breaks         |

## Extensions and tools in more detail

Little Tavern tries to put as much functionality into extensions as possible so users can enable only what they use.

Features that are core UI in SillyTavern, such as lorebooks, author's notes, message editing, branching, per-chat undo,
stats, logprobs, notes, emotions, and context compaction, ship as separate bundled extensions here.

A Little Tavern extension can also contribute server routes, LLM backends, and image providers, not only browser UI.

Some bundled Little Tavern extensions have no standard SillyTavern counterpart:
- AI Edit (let LLM edit cards)
- Artifacts (let LLM show graphic world artifacts like displays, notes, tickets, etc. - out of a huge premade set)
- Bookquotes (use passages from books to influence LLM outputs)
- Tarot (let LLM pull cards from a tarot deck for any reason)
- Strudel (let LLM play premade sounds and compose its own)
- Autosuggest (offer possible actions for the user as simple one-click buttons)
- Message guidance (an OOC section stripped from history to give the LLM one-time instructions)
- Web requests (web search/fetch)
- JavaScript (running code in an isolated environment in the browser)
- Dice (roll any dice, possibly showing graphic result to user)
- Ask (offer the user a choice presented in one of 90 premade styles)
- End-chat (let model decide that it doesn't want to talk to you anymore)

SillyTavern's bundled catalog goes further in other areas, including vector and data-bank memory, speech synthesis,
translation, captioning, regex scripts, and its larger set of image-generation providers.

## SillyTavern compatibility

What carries over:

- SillyTavern JSONL chats through import and export. Import keeps swipes, `extra`, `chat_metadata`, and unknown
  legacy fields; export writes SillyTavern JSONL and flags lossy swipes.
- PNG and JSON character cards, including V2 cards, embedded character books, and SillyTavern depth prompts.
- Light `.charx` imports and exports through the bundled Charx extension: standard card fields, main icon avatar,
  cleaned lorebook entries, and bundled PNG, JPEG, and WebP card assets available through canonical `embeded://`
  markdown image links. Static Risu image tags are converted to that markdown form on import. `.charx` export writes
  a CCv3 card archive with the avatar, all stored card assets using their canonical asset paths, greeting images
  either inlined as bundled assets with Little Tavern metadata or stripped, optional Risu image tags, and either a
  standard ZIP or avatar-prefixed archive layout. Card import settings control upload limits, disabled lorebook
  entries, duplicate names, post-import selection, and media skip summaries; the Charx import panel controls archive
  and image size limits, unused media policy, and Risu tag rewriting. Card export settings control the PNG and JSON
  card spec and host the Charx export panel for greeting images, Risu image tags, and archive layout.
- JSON lorebooks.
- prompt presets, imported into context builders.
- text completion instruct templates.
- Card, lorebook, template, and preset export back to compatible formats.

What does not carry over:

- The data directory layout differs. Profiles live under `storage/users/<handle>/` with a different tree and filenames
  from SillyTavern's `data/<handle>/`, so content moves by import/export rather than copying a user folder as-is.
- Stored chats use Little Tavern's v2 JSONL format, not SillyTavern's JSONL format. Export back to SillyTavern JSONL is
  lossy where v2 data has no SillyTavern field, such as token coverage, edited segments, and continuation or reroll
  provenance.
- Context builders are not the same format as SillyTavern's prompt manager or advanced formatting templates.
  Builder import/export converts SillyTavern presets, but prompt manager fields and preset layout are not shared.
- Little Tavern parses PNG, JSON, and `.charx` character cards, and exports PNG, JSON, and `.charx`. CHARX import
  skips Risu runtime features: the `module.risum` payload, RPack decoding, CBS macros, regex scripts, Lua triggers,
  `backgroundHTML`, variables, interactive buttons, lorebook folders, `@@dont_activate` data entries, and unsupported
  bundled asset formats. CHARX export does not recreate those Risu runtime features, `module.risum`, or `x_meta`.
  Other card formats such as YAML are not imported.
