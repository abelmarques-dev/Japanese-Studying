# Japanese Studying

A desktop app (Electron) for studying Japanese with a Claude tutor (Opus 5.5, through the Claude subscription, not an API key), a searchable library of your own Japanese books, and Anki integration (every change needs your approval, is backed up first, and syncs to AnkiWeb).

## Run it
```
npm run install:all     # first time only
npm run desktop         # builds the client and opens the app
```
For development with hot reload: `npm run dev`, then open http://localhost:5174.

**Packaged app:** `npm run package` builds `release/Japanese Studying-win32-x64/Japanese Studying.exe` (on Linux it builds the Linux app; `npm run package:linux` builds it from Windows). Close the app first, since its files are locked while it runs. The exe uses the same data folder as `npm run desktop`. It finds Claude Code the same way (VS Code extension folder), so the VS Code extension must stay installed.

## How Claude is used
Each reply runs the Claude Code program headless (`claude -p`), found in the VS Code extension folder (or `JPSTUDY_CLAUDE_PATH`), with any `ANTHROPIC_API_KEY` removed from its environment, so it uses the subscription. Conversations continue a Claude Code session (`--resume`). Claude gets no file or shell tools, only this app's own tools, served by `server/src/mcp/server.mjs`, which relays to `server/src/tools/index.js`.

- Model: `JPSTUDY_MODEL` (default `claude-opus-5-5`)
- Tutor instructions: `server/src/prompts/tutor.md` (re-read on every message)
- Furigana: the tutor writes `{漢字|かんじ}`, and the client shows it as ruby text (toggle 振仮名 in the header)

## Library
EPUB, PDF (text-based, not scanned) and TXT (UTF-8 or Shift_JIS). Books are split into chapters and passages of about 500 characters, and indexed with SQLite FTS5 (trigram tokenizer, so Japanese works without word splitting; 1–2 character searches fall back to a plain scan).

## Anki
Uses the **AnkiConnect** add-on (code 2055492159), which only runs while Anki is open. When the app needs Anki and it's closed (the tutor reading cards, approving, undoing, syncing), it **opens Anki itself** and waits up to ~45 s for it. Meanwhile the approve button says "Opening Anki to make the changes…". Just looking at the Anki page doesn't open Anki; that page has an *Open Anki* button instead, and starting the app only syncs if Anki is already open. Code: `server/src/anki.js`.

- Claude can **read** freely: decks with due counts, note types, notes (Anki search syntax), and review stats (weakest cards by lapses and ease).
- Claude can **never write directly**. It calls `anki_propose_changes` (add, edit, move or delete notes; create decks). Changes are checked first: deck and field names, note ids, and Anki's own duplicate check (a flagged duplicate starts unticked). The proposal appears under the reply in the chat and on the Anki page.
- **Approve** (all, some, or after editing fields):
  1. **Backup:** every affected deck is exported as `.apkg` with scheduling, plus a `notes.json` snapshot, in `data/backups/anki/<time>-proposal-<id>/`. If any export fails, nothing is applied.
  2. Apply.
  3. **Sync** with AnkiWeb.
- **Undo** (after a new backup): removes added notes, restores edited fields and tags, moves cards back, re-imports deleted notes from the proposal's `.apkg` (which keeps their review history), and removes created decks if they're empty. Then it syncs.
- Sync also runs when the app starts (if Anki is open), and with *Sync now*.
- AnkiConnect drops connections when requests arrive in parallel, so all requests are queued one at a time. Deck counts use one `multi` request with one `getDeckStats` per deck, because Anki refuses counts for the empty "Default" deck, which would fail a combined request.

## Audio: two voice services
- **Azure Speech:** formal and neutral speech (clerks, teachers, announcements). Voices nanami, keita, aoi, daichi, mayu, naoki, shiori and masaru (HD).
- **ElevenLabs:** native Japanese Voice Library voices for informal and emotional speech (friends, classmates, a hesitant customer). Voices kaori, morioki, hina, kuon, ishibashi, hadou and asahi.
  - Claude writes emotion tags such as `[annoyed]` or `[hesitant]` into those lines. Azure lines have the tags removed, and tags are never shown in the text or the scripts.
  - ElevenLabs runs straight on after ！ and ？, so `withPauses` adds its own `[short pause]` cue after each ！/？ that more speech follows (not inside quotes, not at the end). It stays one recording. Cutting a line into pieces and joining them was tried and left an audible cut.
  - The model (v3 or v4) is chosen in Settings.
  - Library voices need a paid ElevenLabs plan (Starter): the free plan refuses them through the API.
- **Which service speaks a line** follows from its voice (`VOICES` in `server/src/tts.js`).
  - A clip that is all Azure is one SSML request and saved as MP3.
  - A clip with any ElevenLabs line is made line by line as 24 kHz PCM from both services, joined with 450 ms pauses, and saved as one WAV.
- **Settings** shows the ElevenLabs characters used this month.

## Audio (Azure Speech)
Japanese speech comes from Azure's neural voices (Nanami, Keita, Aoi, Daichi, Mayu, Naoki, Shiori) at natural native speed. Code: `server/src/tts.js`. The key and region are entered in **Settings (⚙)** and stored in the settings table. Each clip is made once, on its first play, and cached as `data/audio/<sha1>.mp3`.

- **In replies:** the tutor writes `{{say|日本語}}` (text shown) or `{{listen|日本語}}` (text hidden until revealed). An optional voice and speed can be added: `{{say:keita:slow|…}}`. A whole dialogue is one clip with a voice per character: `{{dialogue|keita(田中):…|nanami(メアリー):…}}` (or `listen-dialogue` to hide the text). In tests, audio is a list of `{ voice, speaker, text }` lines. A multi-line clip must name a voice on every line, a character may not change voice, and a clip has at most 3 speakers (checked in `tests.js`). The client (`Markdown.tsx`) turns these into inline players (`AudioClip.tsx`) right where they are in the text. Each player has play/pause, restart and a 0.75× toggle. Only one clip plays at a time.
- **Free tier:** 500k characters a month.

## Tests (試験) and Practice (練習)
Claude makes them with the `create_test` tool (`server/src/tests.js`).

- **Answer key:** every question carries a key (answer, accepted variants, explanation, rubric). It is stored apart from what the learner sees (`tests.answer_key`) and only revealed after grading. Listening scripts stay hidden the same way, and their audio is made from the private script (`POST /api/tests/:id/audio`).
- **Section types:** reading, grammar, vocabulary, kanji, listening, writing, conversation, translation, other.
- **Question types:** multiple_choice, short_answer, long_answer.
- **Listening audio** is recorded once, in the background right after the test is created (`prepareAudio`). Each part's file name is stored with it in the key, so the test always plays the same recordings, and a part that couldn't be recorded then (e.g. no key yet) is recorded on its first play.
- **Answers** are saved as they're typed.
- **Grading:** multiple choice, and short answers matching the key or an accepted variant, are checked by the app with no Claude call. Everything else goes to one Claude call (no tools, JSON schema) that has the key in hand.
- **Tests** are handed in as a whole and graded in the background.
- **Exercises** are checked question by question. They also have an **Ask Claude** panel: a chat tied to the exercise (`chats.test_id`, hidden from the Tutor's list), where each message privately carries the question the learner is on, plus its key, with the instruction not to give the answer away unless asked.
- **Badges:** tests and exercises not opened yet, or newly corrected.

## The learner: profile, mistakes, progress (`server/src/learner.js`, Progress tab)
- **Profile:** current Genki lesson plus short notes (goals, covered grammar, recurring mistakes, preferences). It's added to the tutor's system prompt on every reply, together with the 15 newest open mistakes. Claude keeps it up to date with the `update_learner_profile` tool, and the learner can edit it.
- **Mistakes:** every checked answer is recorded. Wrong or partly wrong answers become open mistakes, labelled with a short topic by the grader (e.g. "七時 reading (しちじ)"), and a later right answer to the same question marks them known. From the Progress tab the learner can send picked mistakes to the tutor ("Make Anki cards" or "Make an exercise", via the `tutor:ask` event that opens a new Tutor chat) or mark them known.
- **Progress:** accuracy by section type (weakest first) and test scores over time, each with a table view.

## Timed tests and JLPT-style mocks
`create_test` takes `time_limit_minutes` and `jlpt_level`. A timed test hides its questions until **Start** (`tests.started_at`). The clock keeps running while the app is closed. When time is up, answers can no longer be saved, and the test is handed in with what was saved (by the window at 0:00, or on the next open). The tutor prompt describes the JLPT N5–N1 parts and question styles.

## Reading support (Library, `server/src/reading.js`)
- **Furigana and clickable words:** the reader splits a chapter into words with readings using kuromoji (offline, bundled), shows furigana over the kanji (toggle 振仮名), and makes every word clickable.
- **Word card:** shows the reading, dictionary form and meanings from JMdict common words (EDRDG, CC BY-SA 4.0, via jmdict-simplified). The dictionary is downloaded once to `data/dict` the first time a word is looked up. The card also has "Ask the tutor" (with the sentence) and "Make an Anki card" (sent to the tutor as a proposal request).

## Speaking practice (`server/src/speech.js`, `client/src/recorder.ts`, `Speaking.tsx`)
- **Recording:** the window records the microphone and converts it to 16 kHz mono WAV, up to 55 s. Electron allows the microphone permission for the app's own page only.
- **Shadowing:** the 🎤 on `{{say}}` clips sends the recording to Azure's speech recognition with pronunciation assessment (ja-JP). It shows overall and per-word scores (rough: Azure's own voice scores 63–97 per word).
- **Speaking questions** (question type `speaking`, section type `speaking`): the recording is transcribed, the transcript becomes the answer, and the grader judges what was said, not the recognizer's spelling.

## Pictures in the Tutor (`server/src/images.js`, `client/src/pictures.ts`)
- **Adding:** paste (Ctrl+V), drop, or 📎 pick up to 10 PNG/JPEG/WebP/GIF pictures per message. Ones over 2400 px on the long side are scaled down in the window (PNG, or JPEG if still over ~6 MB).
- **Storage:** they're saved as `data/images/<sha1>.<ext>`, listed with the message (`messages.images`), and shown above it (`/api/images/<file>`).
- **Sending:** with pictures, Claude Code gets the message as stream-json input (image blocks plus the text). Resumed sessions keep them, and a replayed transcript only mentions them.
- **Tutor prompt:** for vocabulary pages → Anki, list the page, search Anki for each word, and propose only the missing ones in the matching deck and style, at most ~40 per proposal.

## Phone access (Settings › Phone access; `server/src/remote.js`)
Adapted from the Chatroom app. The phone uses this same server on the computer. There is no sync.

- **Network:** Tailscale `tailscale serve --bg --yes --https=8443 http://127.0.0.1:47621` gives `https://<pc>.<tailnet>.ts.net:8443/` (the Chatroom has 443). The server still listens on 127.0.0.1 only, and nothing in Windows' own settings changes.
- **Sign-in:** a request is remote if it carries Tailscale or forwarding headers. Remote `/api` requests need the session cookie (`jpstudy_session`: HttpOnly, Secure, SameSite=Lax, 1 year) from `/api/remote/login`, which checks the phone password (scrypt hash in settings). The page and its files are open.
- **Computer-only:** Claude Code's `/api/tools`, the voice keys, rebuild, Debug actions, opening Anki, the phone settings, and the handover. Requests from the computer never need the password.
- **Background server** ("Keep running for the phone"):
  - `electron/background.mjs` runs the server without a window, using the app's own exe with `ELECTRON_RUN_AS_NODE=1`. It logs to `data/background.log`.
  - A scheduled task (`electron/autostart.ps1`, AtStartup, S4U: runs as the learner without a stored password) starts it at boot via `electron/background.cmd`. Setting it up asks for UAC once, its hidden window logs to `%TEMP%\japanese-studying-autostart.log`, and success is checked with `schtasks /query`.
  - Closing the window starts the background server again, unless File › Quit completely is used.
- **One server at a time:** the opening window asks `/api/app/identity`. If a background server answers, it posts `/api/app/handover`, and that server waits until no Claude reply or grading is running, then exits. `JPSTUDY_PORT_WAIT` makes either server keep retrying the port for a minute. `npm run package` refuses while the window is open, stops a background server, and restarts it from the new build.
- **Installable phone app:** `client/public/manifest.webmanifest`, `sw.js` (network-first page cache, never `/api`, HTTPS only), and icons made by `npm run icon`.
- **Phone layout:** the rail becomes a bottom bar, side lists become a ☰ drawer, and the Ask panel becomes a bottom sheet (`client/src/phone.css`). A "No connection" strip appears while the computer is unreachable.
- **In the background, Anki is never opened:** there's no screen for it. The phone is told to open it on the computer.

## Maintenance
- **Daily backup:** `VACUUM INTO data/backups/db/study-YYYY-MM-DD.db`, the last 14 kept (`server/src/backup.js`).
- **Help (?)** explains every button. Keep it current (`client/src/Help.tsx`).
- **Debug** (Help › Debug… in the menu, or the link on the Help page): backups, folders, re-recording missing test audio, and rebuild.
- **Rebuild banner:** the packaged app compares `build-info.json` with the newest file in `client/src`, `server/src` and `electron` every 30 s. When the code is newer, "Rebuild and restart" runs `scripts/rebuild-and-restart.mjs` in a console window: it waits for the app to close, runs `npm run package`, and reopens the app.

## Claude plan usage
Each Claude Code request reports the subscription's 5-hour session and weekly usage (`rate_limit_event`: utilization and reset time). The app keeps the latest numbers in `claude.limits` and shows them as two bars in the side rail, with details in Settings. **Check now** refreshes them with a one-word request to the smallest model.

## Used by Japan Guide
Japan Guide (`E:\Programming\Japan Guide`) calls this server on `http://127.0.0.1:47621` from the same computer. Its requests carry
no forwarding headers, so they don't need the phone password. **Keep these working, or tell Japan Guide when one changes:**
- `GET /api/app/identity` → `{ app: 'japanese-studying', mode, pid }`
- Read-only: `GET /api/learner/profile`, `GET /api/progress`, `GET /api/learner/mistakes?status=open`, `GET /api/tests?kind=test|exercise`
- **Handing the tutor a request (preferred):** `POST /api/integration/request { from: 'Japan Guide', title?, message, chatId? }`
  → `{ chatId }` right away, and the reply is written in the background. The chat is titled "Japan Guide: …", stores `origin`,
  and shows a tag in the Tutor's list. Claude is told (not shown) that the message came from Japan Guide. Pass `chatId` to continue
  one of Japan Guide's own chats. Errors: 400 (missing from/message), 404 (not a chat from that app), 409 (still answering),
  403 from the phone. To follow the reply, poll `GET /api/chats` (`running`, `origin`) and `GET /api/chats/:id/messages`.
- Asking the tutor the plain way, as the window does: `POST /api/chats` → `PATCH /api/chats/:id { title: 'Japan Guide: …' }` → `POST /api/chats/:id/messages { content }`.
  The reply comes back as SSE `data:` lines, as JSON objects with these `type`s: `user`, `text` `{ text }`, `tool` `{ name, input, at }`, then `done` or
  `error` `{ message }`. A chat that is already answering refuses a second message (sent as an `error` event). The reply goes on
  if the connection drops, and the app waits for it before quitting.
- `POST /api/tts { text, voice }` → `{ url }`, then `GET /api/audio/<file>`. Clips are cached by content, so repeating a phrase costs
  nothing. Formal voices (Azure) are the right choice here. Casual voices use the learner's paid ElevenLabs characters.

When the server isn't answering, Japan Guide starts `release\Japanese Studying-win32-x64\Japanese Studying.exe`. It never touches
the data folder.

## Where data lives
- Desktop app: `%APPDATA%\japanese-studying\data` (`study.db`, `library/` with the original files, `backups/anki/`, `audio/` clips)
- `npm run dev`: `server/data`

## Layout
```
electron/main.mjs        window + starts the server
server/src/index.js      HTTP API (Fastify)
server/src/claude.js     runs Claude Code, streams the reply
server/src/chat.js       conversations
server/src/library.js    book import, chapters, search
server/src/tools/        tools Claude can call
server/src/mcp/          MCP relay that Claude Code starts
client/src/              React UI (Tutor, Library)
```
