// Reading support for the Library: splits Japanese into words with their readings (kuromoji, offline), and looks words up in JMdict
// (the free Japanese-English dictionary by the Electronic Dictionary Research and Development Group, CC BY-SA 4.0, as packaged by
// jmdict-simplified). The dictionary (common words, about 1.4 MB) is downloaded once, the first time a word is looked up.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import JSZip from 'jszip'
import { dataDir } from './db.js'

const require = createRequire(import.meta.url)
const kuromoji = require('kuromoji')
const dictDir = join(dataDir, 'dict')
const DICT_FILE = join(dictDir, 'jmdict-eng-common.json')

export class ReadingError extends Error {}

// ---------- Words and readings ----------

let tokenizer = null
function getTokenizer() {
  tokenizer ??= new Promise((resolve, reject) => {
    const dicPath = join(dirname(require.resolve('kuromoji/package.json')), 'dict')
    kuromoji.builder({ dicPath }).build((err, t) => (err ? reject(err) : resolve(t)))
  })
  return tokenizer
}

const KANJI = /[㐀-鿿豈-﫿々]/
const toHiragana = (s) => String(s ?? '').replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))

/** The reading for just the kanji part: 食べ + たべ → furigana た over 食 (the kana before and after are left as they are). */
function splitFurigana(surface, reading) {
  let start = 0
  let end = 0
  const s = [...surface]
  const r = [...reading]
  while (start < s.length - 1 && !KANJI.test(s[start]) && toHiragana(s[start]) === r[start]) start++
  while (end < s.length - 1 - start && !KANJI.test(s[s.length - 1 - end]) && toHiragana(s[s.length - 1 - end]) === r[r.length - 1 - end]) end++
  return {
    before: s.slice(0, start).join(''),
    kanji: s.slice(start, s.length - end).join(''),
    ruby: r.slice(start, r.length - end).join(''),
    after: s.slice(s.length - end).join(''),
  }
}

/**
 * Splits text into words. Each: { t: text, r?: reading of the kanji part (when the word has kanji), b?: before/after kana,
 * base?: dictionary form, pos?: part of speech }. Words without kanji or meaning (punctuation) carry only t.
 */
export async function words(text) {
  const t = await getTokenizer()
  return t.tokenize(String(text ?? '')).map((tok) => {
    const word = { t: tok.surface_form }
    if (tok.pos && !['記号'].includes(tok.pos)) {
      word.base = tok.basic_form && tok.basic_form !== '*' ? tok.basic_form : tok.surface_form
      word.pos = tok.pos
    }
    if (KANJI.test(tok.surface_form) && tok.reading && tok.reading !== '*') {
      const f = splitFurigana(tok.surface_form, toHiragana(tok.reading))
      if (f.ruby) Object.assign(word, { pre: f.before, k: f.kanji, r: f.ruby, post: f.after, reading: toHiragana(tok.reading) })
    }
    return word
  })
}

// ---------- Dictionary ----------

let dict = null // Map: written form or reading → entries

async function downloadDict() {
  const rel = await fetch('https://api.github.com/repos/scriptin/jmdict-simplified/releases/latest', {
    headers: { 'user-agent': 'japanese-studying-app', accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(30000),
  })
  if (!rel.ok) throw new ReadingError(`Could not find the dictionary download (${rel.status}).`)
  const asset = (await rel.json()).assets?.find((a) => /^jmdict-eng-common-.*\.json\.zip$/.test(a.name))
  if (!asset) throw new ReadingError('The dictionary download was not found.')
  const zip = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(120000) })
  if (!zip.ok) throw new ReadingError(`The dictionary download failed (${zip.status}).`)
  const files = await JSZip.loadAsync(Buffer.from(await zip.arrayBuffer()))
  const json = files.file(/\.json$/)[0]
  if (!json) throw new ReadingError('The dictionary download was empty.')
  mkdirSync(dictDir, { recursive: true })
  writeFileSync(DICT_FILE, await json.async('string'), 'utf8')
}

async function getDict() {
  if (dict) return dict
  if (!existsSync(DICT_FILE)) await downloadDict()
  const data = JSON.parse(readFileSync(DICT_FILE, 'utf8'))
  const map = new Map()
  const add = (key, entry) => {
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(entry)
  }
  for (const w of data.words ?? []) {
    const entry = {
      written: (w.kanji ?? []).map((k) => k.text),
      readings: (w.kana ?? []).map((k) => k.text),
      senses: (w.sense ?? []).slice(0, 4).map((s) => ({ pos: s.partOfSpeech ?? [], gloss: (s.gloss ?? []).map((g) => g.text).slice(0, 4) })),
    }
    for (const k of entry.written) add(k, entry)
    for (const k of entry.readings) add(k, entry)
  }
  dict = map
  return dict
}

/** Dictionary entries for a word: tries its dictionary form, then the word as written. Prefers entries with the same reading. */
export async function lookup({ word, base, reading }) {
  const d = await getDict()
  const found = d.get(base) ?? d.get(word) ?? []
  const hira = toHiragana(reading ?? '')
  return [...found]
    .sort((a, b) => Number(b.readings.includes(hira)) - Number(a.readings.includes(hira)))
    .slice(0, 3)
}

export const dictionaryReady = () => existsSync(DICT_FILE)
