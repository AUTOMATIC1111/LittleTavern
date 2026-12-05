Read FILES.txt for quick file index, don't spawn an agent to study the code. Core files are in the main FILES.txt; each extension and the top-level tests have their own FILES.txt next to them. If you add a new file that is meant to be committed, add it to the FILES.txt of the closest directory that has one (or edit if something changes drastically).

Read notes.txt at start, and leave notes for yourself for later for things that can't be inferred from existing files (like environment, running commands, interacting with user, etc...).

Do not add comments. Write code that is understandable without comments. Only do in very rare cases when there's genuinely something that needs serious clarification.

I hate names starting with underscores. Do not use them.

Do not use em dash.

Do not start HTTP servers on different ports. If you need one, use port 9123. If it's running, kill and relaunch there. After finishing the task, persist the server so that the user can open and view results too.

Unless you really doubt your changes, do not do visual inspection of changes - screenshots cost a lot of tokens. But if you feel you need it, use it.

Never delete or modify the real storage/ directory.

We are in early development, so don't bother about backwards compatibility.

I really don't like when elements move down in UI due to something appearing, especially if this is caused by an interaction with an element and as a result this element moves away from the mouse. For actions that are almost always successful and quick, there's no need to report to user about their success with text added somewhere.

All SVG belong in CSS, never in HTML or JS.

Restart server after making changes that rely on server: `node localscripts/server.js` (this command can also be used to start it).

Do not edit TODO.txt.

When adding features that affect LLM context generation, be extra careful that they integrate properly with `message-context` extension.

Don't be too hasty to implement things. If something has a hidden cost that the user may not realize, it's better to talk about it to him rather than blindly start working.

Do not report about following any of those rules above, just follow them.

Speak English to me.
