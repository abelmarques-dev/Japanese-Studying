# Japanese Studying

A desktop app (Electron) for studying Japanese with a Claude tutor (Sonnet 5.5, through the Claude subscription, not an API key), a searchable library of your own Japanese books, and Anki integration (every change needs your approval, is backed up first, and syncs to AnkiWeb).

## Run it
```
npm run install:all     # first time only
npm run desktop         # builds the client and opens the app
```
For development with hot reload: `npm run dev`, then open http://localhost:5174.

**Packaged app:** `npm run package` builds `release/Japanese Studying-win32-x64/Japanese Studying.exe` (on Linux it builds the Linux app; `npm run package:linux` builds it from Windows). Close the app first, since its files are locked while it runs. The exe uses the same data folder as `npm run desktop`. It finds Claude Code the same way (VS Code extension folder), so the VS Code extension must stay installed.

## How Claude is used
Each reply runs the Claude Code program headless (`claude -p`), found in the VS Code extension folder (or `JPSTUDY_CLAUDE_PATH`), with any `ANTHROPIC_API_KEY` removed from its environment, so it uses the subscription. Conversations continue a Claude Code session (`--resume`). Claude gets no file or shell tools, only this app's own tools, served by `server/src/mcp/server.mjs`, which relays to `server/src/tools/index.js`.

- Model: `JPSTUDY_MODEL` (default `claude-sonnet-5-5`)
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

## Where data lives
- Desktop app: `%APPDATA%\japanese-studying\data` (`study.db`, `library/` with the original files, `backups/anki/`)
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
