// The book library: imports EPUB, PDF and TXT files, splits them into chapters and passages, and searches them.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import JSZip from 'jszip'
import { parse as parseHtml } from 'node-html-parser'
import { dataDir, db, transaction } from './db.js'

export const libraryDir = join(dataDir, 'library')
mkdirSync(libraryDir, { recursive: true })

const PASSAGE_TARGET = 500 // characters per passage, roughly
const PASSAGE_MAX = 900

// ---------- Text helpers ----------

function cleanText(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t　]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Splits a chapter's text into passages at paragraph (and if needed, sentence) boundaries. */
export function toPassages(text) {
  const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter(Boolean)
  const pieces = []
  for (const p of paragraphs) {
    if (p.length <= PASSAGE_MAX) {
      pieces.push(p)
      continue
    }
    // A very long paragraph: cut after sentence endings (Japanese or Western).
    let current = ''
    for (const sentence of p.match(/[^。！？!?.]+[。！？!?.」』）)]*|.+$/g) ?? [p]) {
      if (current && current.length + sentence.length > PASSAGE_TARGET) {
        pieces.push(current)
        current = ''
      }
      current += sentence
      while (current.length > PASSAGE_MAX) {
        pieces.push(current.slice(0, PASSAGE_MAX))
        current = current.slice(PASSAGE_MAX)
      }
    }
    if (current) pieces.push(current)
  }
  const passages = []
  let current = ''
  for (const piece of pieces) {
    if (current && current.length + piece.length > PASSAGE_TARGET) {
      passages.push(current)
      current = ''
    }
    current = current ? `${current}\n${piece}` : piece
  }
  if (current) passages.push(current)
  return passages
}

/** Text from an HTML/XHTML document, without furigana readings (<rt>, <rp>) so search finds the plain words. */
function htmlToText(html) {
  const root = parseHtml(html, { blockTextElements: { script: false, style: false, noscript: false } })
  root.querySelectorAll('rt, rp').forEach((n) => n.remove())
  const body = root.querySelector('body') ?? root
  return cleanText(body.structuredText ?? body.text)
}

function decodeText(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^﻿/, '')
  } catch {
    // Older Japanese text files are often Shift_JIS.
    return new TextDecoder('shift_jis').decode(buffer)
  }
}

// ---------- Parsers: each returns { title, author, chapters: [{ title, text }] } ----------

async function parseEpub(buffer, fallbackTitle) {
  const zip = await JSZip.loadAsync(buffer)
  const read = async (path) => {
    const file = zip.file(path) ?? zip.file(decodeURIComponent(path))
    return file ? file.async('string') : null
  }
  const container = await read('META-INF/container.xml')
  const opfPath = container?.match(/full-path="([^"]+)"/)?.[1]
  if (!opfPath) throw new Error('This EPUB has no package file (META-INF/container.xml is missing or broken).')
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : ''
  const opf = parseHtml(await read(opfPath), { lowerCaseTagName: false })
  const meta = (tag) => opf.querySelector(tag)?.text?.trim() || null
  const title = meta('dc\\:title') ?? fallbackTitle
  const author = meta('dc\\:creator')

  const manifest = new Map()
  for (const item of opf.querySelectorAll('item')) {
    manifest.set(item.getAttribute('id'), { href: item.getAttribute('href'), type: item.getAttribute('media-type'), props: item.getAttribute('properties') ?? '' })
  }
  const resolvePath = (href) => {
    const parts = (opfDir + href.split('#')[0]).split('/')
    const out = []
    for (const p of parts) {
      if (p === '..') out.pop()
      else if (p !== '.') out.push(p)
    }
    return out.join('/')
  }

  // Chapter titles from the table of contents, when there is one (EPUB 3 nav or EPUB 2 NCX).
  const tocTitles = new Map()
  const navItem = [...manifest.values()].find((m) => m.props.includes('nav'))
  const ncxItem = [...manifest.values()].find((m) => m.type === 'application/x-dtbncx+xml')
  try {
    if (navItem) {
      const navPath = resolvePath(navItem.href)
      const navDir = navPath.includes('/') ? navPath.slice(0, navPath.lastIndexOf('/') + 1) : ''
      const nav = parseHtml(await read(navPath))
      for (const a of nav.querySelectorAll('nav a')) {
        const href = a.getAttribute('href')
        if (!href) continue
        const target = resolvePath(navDir.slice(opfDir.length) + href)
        if (!tocTitles.has(target)) tocTitles.set(target, a.text.trim())
      }
    } else if (ncxItem) {
      const ncxPath = resolvePath(ncxItem.href)
      const ncxDir = ncxPath.includes('/') ? ncxPath.slice(0, ncxPath.lastIndexOf('/') + 1) : ''
      const ncx = parseHtml(await read(ncxPath), { lowerCaseTagName: false })
      for (const point of ncx.querySelectorAll('navPoint')) {
        const src = point.querySelector('content')?.getAttribute('src')
        const label = point.querySelector('text')?.text?.trim()
        if (!src || !label) continue
        const target = resolvePath(ncxDir.slice(opfDir.length) + src)
        if (!tocTitles.has(target)) tocTitles.set(target, label)
      }
    }
  } catch {
    // a broken table of contents only costs the chapter titles
  }

  const chapters = []
  for (const ref of opf.querySelectorAll('itemref')) {
    const item = manifest.get(ref.getAttribute('idref'))
    if (!item || !/html|xml/.test(item.type ?? '')) continue
    const path = resolvePath(item.href)
    const html = await read(path)
    if (!html) continue
    const text = htmlToText(html)
    if (text.length < 20) continue // covers, blank pages
    const heading = parseHtml(html).querySelector('h1, h2, h3')?.text?.trim()
    chapters.push({ title: tocTitles.get(path) || heading || `Section ${chapters.length + 1}`, text })
  }
  return { title, author, chapters }
}

async function parsePdf(buffer, fallbackTitle) {
  const { extractText, getDocumentProxy, getMeta } = await import('unpdf')
  const pdf = await getDocumentProxy(new Uint8Array(buffer))
  let title = fallbackTitle
  let author = null
  try {
    const { info } = await getMeta(pdf)
    if (info?.Title?.trim()) title = info.Title.trim()
    if (info?.Author?.trim()) author = info.Author.trim()
  } catch {
    // no metadata
  }
  const { text: pages } = await extractText(pdf, { mergePages: false })
  const total = pages.join('').replace(/\s/g, '').length
  if (total < 50) {
    throw new Error('This PDF has no text in it (it is probably pictures of pages), so it cannot be searched. Only PDFs with real text can be imported.')
  }
  // PDFs have no reliable chapters: group them by 10 pages.
  const chapters = []
  for (let i = 0; i < pages.length; i += 10) {
    const text = cleanText(pages.slice(i, i + 10).join('\n\n'))
    if (text) chapters.push({ title: `Pages ${i + 1}–${Math.min(i + 10, pages.length)}`, text })
  }
  return { title, author, chapters }
}

function parseTxt(buffer, fallbackTitle) {
  const text = cleanText(decodeText(buffer))
  // Split at chapter headings when the text has them, else into parts of about 20,000 characters.
  const heading = /^(第[0-9０-９一二三四五六七八九十百]+[章話部課節]|Chapter\s+\d+|Lesson\s+\d+|CHAPTER\s+\d+).*$/gm
  const marks = [...text.matchAll(heading)]
  const chapters = []
  if (marks.length >= 2) {
    if (marks[0].index > 0) chapters.push({ title: 'Beginning', text: text.slice(0, marks[0].index).trim() })
    marks.forEach((m, i) => chapters.push({ title: m[0].trim().slice(0, 80), text: text.slice(m.index, marks[i + 1]?.index ?? text.length).trim() }))
  } else {
    const parts = toPassages(text)
    let current = ''
    for (const p of parts) {
      current += (current ? '\n' : '') + p
      if (current.length > 20000) {
        chapters.push({ title: `Part ${chapters.length + 1}`, text: current })
        current = ''
      }
    }
    if (current) chapters.push({ title: chapters.length ? `Part ${chapters.length + 1}` : 'Text', text: current })
  }
  return { title: fallbackTitle, author: null, chapters: chapters.filter((c) => c.text) }
}

// ---------- Import, list, delete ----------

export const SUPPORTED = ['.epub', '.pdf', '.txt']

export async function importBook(filename, buffer) {
  const ext = extname(filename).toLowerCase()
  const fallbackTitle = filename.slice(0, filename.length - ext.length)
  let parsed
  if (ext === '.epub') parsed = await parseEpub(buffer, fallbackTitle)
  else if (ext === '.pdf') parsed = await parsePdf(buffer, fallbackTitle)
  else if (ext === '.txt') parsed = parseTxt(buffer, fallbackTitle)
  else throw new Error(`Unsupported file type ${ext || '(none)'}. Supported: ${SUPPORTED.join(', ')}`)
  if (!parsed.chapters.length) throw new Error('No text was found in this file.')

  const chars = parsed.chapters.reduce((n, c) => n + c.text.length, 0)
  const bookId = transaction(() => {
    const { lastInsertRowid } = db
      .prepare('INSERT INTO books (title, author, format, file, chars) VALUES (?, ?, ?, ?, ?)')
      .run(parsed.title, parsed.author, ext.slice(1), '', chars)
    const id = Number(lastInsertRowid)
    const addChapter = db.prepare('INSERT INTO chapters (book_id, position, title, chars) VALUES (?, ?, ?, ?)')
    const addPassage = db.prepare('INSERT INTO passages (chapter_id, position, text) VALUES (?, ?, ?)')
    parsed.chapters.forEach((c, i) => {
      const chapterId = Number(addChapter.run(id, i + 1, c.title, c.text.length).lastInsertRowid)
      toPassages(c.text).forEach((p, j) => addPassage.run(chapterId, j + 1, p))
    })
    return id
  })
  // Keep the original file beside the database.
  const stored = `${bookId}${ext}`
  writeFileSync(join(libraryDir, stored), buffer)
  db.prepare('UPDATE books SET file = ? WHERE id = ?').run(stored, bookId)
  return getBook(bookId)
}

export function listBooks() {
  return db
    .prepare(
      `SELECT b.id, b.title, b.author, b.format, b.chars, b.added_at AS addedAt, COUNT(c.id) AS chapters
       FROM books b LEFT JOIN chapters c ON c.book_id = b.id GROUP BY b.id ORDER BY b.title COLLATE NOCASE`,
    )
    .all()
}

export function getBook(id) {
  return listBooks().find((b) => b.id === Number(id)) ?? null
}

export function deleteBook(id) {
  const book = db.prepare('SELECT file FROM books WHERE id = ?').get(id)
  if (!book) return false
  db.prepare('DELETE FROM books WHERE id = ?').run(id)
  if (book.file) rmSync(join(libraryDir, book.file), { force: true })
  return true
}

export function listChapters(bookId) {
  return db
    .prepare(
      `SELECT c.position AS chapter, c.title, c.chars, COUNT(p.id) AS passages
       FROM chapters c LEFT JOIN passages p ON p.chapter_id = c.id WHERE c.book_id = ? GROUP BY c.id ORDER BY c.position`,
    )
    .all(bookId)
}

/** Passages of one chapter, starting at `from` (1-based), up to about maxChars characters. */
export function readChapter(bookId, chapter, from = 1, maxChars = 4000) {
  const ch = db.prepare('SELECT id, title FROM chapters WHERE book_id = ? AND position = ?').get(bookId, chapter)
  if (!ch) return null
  const total = db.prepare('SELECT COUNT(*) AS n FROM passages WHERE chapter_id = ?').get(ch.id).n
  const rows = db.prepare('SELECT position, text FROM passages WHERE chapter_id = ? AND position >= ? ORDER BY position').iterate(ch.id, from)
  const passages = []
  let chars = 0
  for (const row of rows) {
    if (passages.length && chars + row.text.length > maxChars) break
    passages.push({ passage: row.position, text: row.text })
    chars += row.text.length
  }
  return { title: ch.title, totalPassages: total, passages }
}

/** Full-text search. Queries of 3+ characters use the trigram index; shorter ones (e.g. a single kanji) scan with LIKE. */
export function searchBooks(query, { bookId = null, limit = 10 } = {}) {
  const q = String(query ?? '').trim()
  if (!q) return []
  const terms = q.split(/\s+/).filter(Boolean)
  const useFts = terms.every((t) => [...t].length >= 3)
  const bookFilter = bookId ? 'AND b.id = ?' : ''
  const bookArgs = bookId ? [Number(bookId)] : []
  const select = `SELECT b.id AS bookId, b.title AS book, c.position AS chapter, c.title AS chapterTitle, p.position AS passage, p.text`
  const join = `JOIN chapters c ON c.id = p.chapter_id JOIN books b ON b.id = c.book_id`
  let rows
  if (useFts) {
    const match = terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ')
    rows = db
      .prepare(`${select} FROM passages_fts f JOIN passages p ON p.id = f.rowid ${join} WHERE passages_fts MATCH ? ${bookFilter} ORDER BY rank LIMIT ?`)
      .all(match, ...bookArgs, limit)
  } else {
    const where = terms.map(() => 'p.text LIKE ?').join(' AND ')
    rows = db
      .prepare(`${select} FROM passages p ${join} WHERE ${where} ${bookFilter} ORDER BY b.id, c.position, p.position LIMIT ?`)
      .all(...terms.map((t) => `%${t}%`), ...bookArgs, limit)
  }
  return rows.map((r) => ({ ...r, snippet: snippet(r.text, terms[0]) }))
}

function snippet(text, term, radius = 120) {
  const i = text.indexOf(term)
  if (i < 0) return text.slice(0, radius * 2)
  const start = Math.max(0, i - radius)
  const end = Math.min(text.length, i + term.length + radius)
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}
