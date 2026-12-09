# Command assistant (type or speak)

A small chat-style panel in the top bar (chat icon, or **Ctrl+K**). The user **types or speaks** where they want to go,
for example "all employees" or "my leaves", and the app opens that screen.
The mic button lives inside the panel and writes the recognised words into the text box, so typing and speaking share one path.

**It only opens screens** (plus "help" and "go back"). It is a command box, not a question-answering chatbot:
it never answers questions and never approves, deletes, downloads or changes data. There is no wake word and no always-on microphone.

Full guide (design decisions, security, how to extend, troubleshooting): `docs/EMS_Command_Assistant_Guide.pdf`.

## Files

| File | Job |
|---|---|
| `voiceCommands.js` | The command list, the matcher and the typing suggestions. Pure JavaScript (no React/browser) so it is unit-testable. **The only place that decides what a sentence means** - spoken or typed. |
| `useSpeechRecognition.js` | Wraps the browser Web Speech API: one sentence in, text out. Closes the mic automatically. |
| `../components/CommandAssistant.jsx` | The chat panel: conversation, text box, mic, suggestions. Calls the matcher, checks access, calls `navigate()`. Mounted once in `Layout.jsx`. |
| `voiceCommands.test.js` | Fast tests, no dependencies: `npm run test:voice` |
| `CommandAssistant.e2e.test.jsx` | Component tests with a fake recogniser (needs Vitest, see the header of the file). |

## Add or change a command

1. Edit the `COMMANDS` array in `voiceCommands.js`: `{ id, label, path, access, phrases: [...] }`.
2. `access` must match the route guard in `App.jsx` and the sidebar entry in `Layout.jsx`
   (`'all'`, `{ roles: [...] }` or `{ hiring: 'staff' | 'requisitions' | 'approvals' | 'all' }`).
3. Keep phrases short. Filler words (show, open, go to, please, the, my) and plural endings are ignored automatically.
4. Add a line to `voiceCommands.test.js`, then run `npm run test:voice`.
   The tests fail if a path is not a real route, if access differs from the sidebar, or if two commands share a phrase.

## Rules that must not be broken

- Navigation only. Do not add commands that change data, and do not make the box answer questions without a separate security review.
- Backend stays the real security check. The access check here only gives a friendly message.
- Do not store or log what was typed or said. The conversation lives in memory only.
- Do not add always-on listening.
