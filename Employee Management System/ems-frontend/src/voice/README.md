# Voice navigation

Push-to-talk: press the mic button in the top bar, say one sentence ("show all employees"), the app opens that screen.
**It only navigates.** It never approves, deletes, downloads or changes data. There is no wake word and no always-on microphone.

Full documentation (design decisions, security, how to extend, troubleshooting): `docs/EMS_Voice_Navigation_Guide.pdf`.

## Files

| File | Job |
|---|---|
| `voiceCommands.js` | The command list and the matcher. Pure JavaScript (no React/browser) so it is unit-testable. **The only place that decides what a sentence means.** |
| `useSpeechRecognition.js` | Wraps the browser Web Speech API: one sentence in, text out. Closes the mic automatically. |
| `../components/VoiceNavigator.jsx` | The mic button + popup. Calls the matcher, checks access, calls `navigate()`. Mounted once in `Layout.jsx`. |
| `voiceCommands.test.js` | Fast tests, no dependencies: `npm run test:voice` |
| `VoiceNavigator.e2e.test.jsx` | Component tests with a fake recogniser (needs Vitest, see the header of the file). |

## Add or change a command

1. Edit the `COMMANDS` array in `voiceCommands.js`: `{ id, label, path, access, phrases: [...] }`.
2. `access` must match the route guard in `App.jsx` and the sidebar entry in `Layout.jsx`
   (`'all'`, `{ roles: [...] }` or `{ hiring: 'staff' | 'requisitions' | 'approvals' | 'all' }`).
3. Keep phrases short. Filler words (show, open, go to, please, the, my) and plural endings are ignored automatically.
4. Add a line to `voiceCommands.test.js`, then run `npm run test:voice`.
   The tests fail if a path is not a real route, if access differs from the sidebar, or if two commands share a phrase.

## Rules that must not be broken

- Navigation only. Do not add commands that change data.
- Backend stays the real security check. The access check here only gives a friendly message.
- Do not store or log what was said.
- Do not add always-on listening.
