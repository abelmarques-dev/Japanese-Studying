// The tools Claude can use while it answers. The MCP server (mcp/server.mjs) lists and calls these through /api/tools.
// Each tool: { name, description, inputSchema, run(args) → string }.

import { listBooks, listChapters, readChapter, searchBooks } from '../library.js'
import * as anki from '../anki.js'

const json = (value) => JSON.stringify(value, null, 1)

const tools = [
  {
    name: 'list_books',
    description: "Lists the books in the learner's library, with their ids and number of chapters.",
    inputSchema: { type: 'object', properties: {} },
    run: () => {
      const books = listBooks()
      return books.length ? json(books.map(({ id, title, author, format, chapters, chars }) => ({ id, title, author, format, chapters, chars }))) : 'The library is empty.'
    },
  },
  {
    name: 'list_chapters',
    description: 'Lists the chapters of one book (their numbers, titles, and how many passages each has).',
    inputSchema: { type: 'object', properties: { book_id: { type: 'integer' } }, required: ['book_id'] },
    run: ({ book_id }) => {
      const chapters = listChapters(book_id)
      return chapters.length ? json(chapters) : `No book with id ${book_id}.`
    },
  },
  {
    name: 'search_books',
    description:
      'Full-text search across the library (or one book). Works with Japanese (kanji, kana) and English. Several words separated by spaces must all appear. ' +
      'Returns matching passages with their book id, chapter and passage numbers, and a snippet; use read_chapter to read around a match.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        book_id: { type: 'integer', description: 'Only search this book.' },
        limit: { type: 'integer', description: 'Most results to return (default 10, max 30).' },
      },
      required: ['query'],
    },
    run: ({ query, book_id, limit }) => {
      const results = searchBooks(query, { bookId: book_id, limit: Math.min(Math.max(Number(limit) || 10, 1), 30) })
      return results.length ? json(results.map(({ text, ...r }) => r)) : `Nothing found for "${query}".`
    },
  },
  {
    name: 'read_chapter',
    description: 'Reads the text of one chapter, starting at a passage number (default 1), up to max_chars characters (default 4000, max 12000). Call again with a later from_passage to continue.',
    inputSchema: {
      type: 'object',
      properties: {
        book_id: { type: 'integer' },
        chapter: { type: 'integer' },
        from_passage: { type: 'integer' },
        max_chars: { type: 'integer' },
      },
      required: ['book_id', 'chapter'],
    },
    run: ({ book_id, chapter, from_passage, max_chars }) => {
      const result = readChapter(book_id, chapter, Math.max(Number(from_passage) || 1, 1), Math.min(Math.max(Number(max_chars) || 4000, 500), 12000))
      if (!result) return `Book ${book_id} has no chapter ${chapter}.`
      const last = result.passages.at(-1)?.passage ?? 0
      return json({ ...result, more: last < result.totalPassages ? `Continue with from_passage ${last + 1}.` : 'End of chapter.' })
    },
  },
]

// ---------- Anki (read freely; changes only as proposals the learner approves) ----------

const changeSchema = {
  type: 'object',
  properties: {
    type: { type: 'string', enum: ['add_note', 'update_note', 'delete_note', 'move_note', 'create_deck'] },
    deck: { type: 'string', description: 'add_note: the deck to add to. move_note: the deck to move to. create_deck: the new deck name (use "Parent::Child" for a subdeck).' },
    noteType: { type: 'string', description: 'add_note: the note type (see anki_note_types).' },
    noteId: { type: 'integer', description: 'update_note, delete_note, move_note: the note id.' },
    fields: { type: 'object', additionalProperties: { type: 'string' }, description: 'add_note: all fields. update_note: only the fields that change. Values may contain simple HTML.' },
    tags: { type: 'array', items: { type: 'string' }, description: 'add_note: tags. update_note: the complete new tag list.' },
  },
  required: ['type'],
}

tools.push(
  {
    name: 'anki_decks',
    description: "Lists the learner's Anki decks with their card counts (total, and due today: new, learning, review).",
    inputSchema: { type: 'object', properties: {} },
    run: async () => json(await anki.decks()),
  },
  {
    name: 'anki_note_types',
    description: 'Lists the note types (models) in Anki and their fields. Check this before proposing new notes.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => json(await anki.noteTypes()),
  },
  {
    name: 'anki_find_notes',
    description:
      'Searches Anki notes with Anki search syntax and returns their id, note type, fields, tags and decks. Examples: "deck:Verbs 04*", ' +
      '"\\"deck:Lesson 3 Vocabulary\\"", "front:*eat*", "tag:lesson3", "added:7", "rated:7:1" (failed in the last 7 days). ' +
      'Quote deck names that contain spaces. Returns at most `limit` notes (default 30, max 100) and the total count.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] },
    run: async ({ query, limit }) => {
      const { total, notes } = await anki.findNotes(query, Math.min(Math.max(Number(limit) || 30, 1), 100))
      return json({ total, shown: notes.length, notes: notes.map(({ cards, ...n }) => n) })
    },
  },
  {
    name: 'anki_card_stats',
    description:
      'Review statistics for the cards matching an Anki search (e.g. "deck:Verbs*", or "deck:*" for everything): counts by state, ' +
      'suspended, average interval, and the weakest cards (most lapses, lowest ease). Use it to find what the learner struggles with.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', description: 'How many weakest cards to list (default 20).' } }, required: ['query'] },
    run: async ({ query, limit }) => json(await anki.cardStats(query, Math.min(Math.max(Number(limit) || 20, 1), 100))),
  },
  {
    name: 'anki_propose_changes',
    description:
      'Proposes changes to Anki: adding, editing, moving or deleting notes, and creating decks. NOTHING is changed by this tool: the learner ' +
      'reviews the proposal in the app and approves or rejects it (they may approve only part, or edit it). On approval the app backs up ' +
      'the affected decks, applies the changes and syncs. Match the style of the learner\'s existing cards in that deck (look at a few first ' +
      'with anki_find_notes). Put all related changes in one proposal, with a short summary of what and why.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'One or two sentences: what these changes do and why.' },
        changes: { type: 'array', items: changeSchema },
      },
      required: ['summary', 'changes'],
    },
    run: async ({ summary, changes }, { chatId }) => {
      const { id, problems } = await anki.propose({ summary, changes, chatId })
      if (!id) return `Nothing was proposed; every change had a problem:\n${problems.join('\n')}`
      const p = anki.getProposal(id)
      return [
        `Proposal #${id} with ${p.changes.length} change(s) is waiting for the learner's approval in the app. Nothing has been changed yet.`,
        ...p.changes.filter((c) => c.warning).map((c) => `Warning on "${anki.describe(c)}": ${c.warning}`),
        ...(problems.length ? ['These changes were left out because of problems:', ...problems] : []),
        'Tell the learner briefly what you proposed; they will see an approval panel below your message.',
      ].join('\n')
    },
  },
)

export const toolList = () => tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))

export async function callTool(name, args, context = {}) {
  const tool = tools.find((t) => t.name === name)
  if (!tool) return { text: `Unknown tool ${name}.`, isError: true }
  try {
    return { text: String(await tool.run(args ?? {}, context)) }
  } catch (err) {
    return { text: `${name} failed: ${err.message}`, isError: true }
  }
}
