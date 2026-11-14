Read FILES.txt for quick file index, don't spawn an agent to study the code. If you add a new file that is meant to be committed, add it to FILES.txt (or edit if something changes drastically).

Do not add comments. Write code that is understandable without comments. Only do in very rare cases when there's genuinely something that needs serious clarification.

I hate names starting with underscores. Do not use them.

Do not use em dash.

Do not start HTTP servers on different ports. If you need one, use port 9123. If it's running, kill and relaunch there.

Never delete or modify the real storage/ directory. For manual server or browser verification, set TAVERN_STORAGE to a temporary directory. Tests must use temporary storage.

Do not report about following any of those rules above, just follow them.

Speak English to me.
