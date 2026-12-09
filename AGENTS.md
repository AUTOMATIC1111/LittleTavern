## Session & Repo Workflow
- At session start, read `FILES.txt` and `notes.txt`. Do not spawn an agent to explore the codebase.
  - Core files are in the root `FILES.txt`; extensions and top-level tests have their own `FILES.txt` next to them.
  - When adding a committed file (or making major structural changes), update the closest `FILES.txt`.
  - Open relevant `notes/<topic>.txt` files before working on a matching subsystem.
  - When you discover non-obvious details, quirks, or constraints that cannot be easily inferred from code, record them in the matching `notes/<topic>.txt` file (or create a new one and record in `notes.txt`).
  - Update or remove outdated notes.
- Do not rush into implementation. If a request has a hidden cost or tradeoff the user may not realize, discuss it first.

## Hard Constraints
- Never delete or modify `./storage/`.
- Do not edit `TODO.txt` (user does it after verification).

## Server & Inspection
- Do not launch extra instances of the app server on other ports. Always run the app server on port 9123 using `node localscripts/server.js`.
- Run `node localscripts/server.js` after server-side changes. It stops any existing instance on port 9123, starts a detached server, waits until it is healthy, and exits (logs go to `server.log`). Leave the server running when you finish.
- Skip visual/screenshot inspection unless you genuinely doubt your UI changes (screenshots cost a lot of tokens).

## Code & UI Rules
- Early development: do not worry about backwards compatibility.
- When changing features that affect LLM context generation, make sure they integrate properly with the `message-context` extension.
- Write self-explanatory code without comments. Only add a comment in rare cases that genuinely need serious clarification.
- Never use names starting with underscores (variables, functions, properties, parameters, or files).
- Do not use em dashes anywhere.
- When working on adding new UI or changing existing, refer to `STYLE.md`.
- All SVGs belong in CSS, never in HTML or JS.
- Avoid layout shifts where new elements push UI downward, especially pushing an interacted element away from the cursor. Do not add status text confirming quick actions that almost always succeed.

## Communication
- Speak English.
- Do not report that you are following any of these rules; just follow them.
