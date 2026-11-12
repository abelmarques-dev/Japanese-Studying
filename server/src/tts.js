// Japanese speech from two services:
// - Azure Speech (neural voices): formal, neutral speech (shop clerks, teachers, announcements, narration).
// - ElevenLabs (native Japanese voices, models v3/v4): informal, emotional speech (friends, classmates, a hesitant customer). Emotion
//   comes from tags written in the line itself, e.g. "[annoyed] うそじゃないよ！". Azure ignores such tags (they are removed).
// Which service speaks a line follows from its voice. A dialogue may mix both: each line is made on its own service and the pieces
// are joined into one clip (WAV). A clip that is Azure only is one request and an MP3, as before.
// Each clip is made once and kept in data/audio (named by a hash of what was said and how), so playing it again costs nothing.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir, getSetting, setSetting } from './db.js'

export const audioDir = join(dataDir, 'audio')
mkdirSync(audioDir, { recursive: true })

/** The voices Claude may name (short name → service and voice). nanami is the default. */
export const VOICES = {
  // Azure: calm, clear, neutral. For formal speech.
  nanami: { engine: 'azure', id: 'ja-JP-NanamiNeural', label: 'Nanami (woman)', role: 'formal' },
  keita: { engine: 'azure', id: 'ja-JP-KeitaNeural', label: 'Keita (man)', role: 'formal' },
  aoi: { engine: 'azure', id: 'ja-JP-AoiNeural', label: 'Aoi (girl)', role: 'formal' },
  daichi: { engine: 'azure', id: 'ja-JP-DaichiNeural', label: 'Daichi (man)', role: 'formal' },
  mayu: { engine: 'azure', id: 'ja-JP-MayuNeural', label: 'Mayu (woman)', role: 'formal' },
  naoki: { engine: 'azure', id: 'ja-JP-NaokiNeural', label: 'Naoki (man)', role: 'formal' },
  shiori: { engine: 'azure', id: 'ja-JP-ShioriNeural', label: 'Shiori (woman)', role: 'formal' },
  masaru: { engine: 'azure', id: 'ja-JP-Masaru:DragonHDLatestNeural', label: 'Masaru HD (man, more expressive)', role: 'formal' },
  // ElevenLabs: native Japanese speakers from the Voice Library. For informal, emotional speech.
  kaori: { engine: 'eleven', id: 'G3EZ8O36A0x9lmeOtr0f', label: 'Kaori (woman, friendly)', role: 'casual' },
  morioki: { engine: 'eleven', id: '8EkOjt4xTPGMclNlh1pk', label: 'Morioki (young woman, soft)', role: 'casual' },
  hina: { engine: 'eleven', id: 'lhTvHflPVOqgSWyuWQry', label: 'Hina (young woman, cute)', role: 'casual' },
  kuon: { engine: 'eleven', id: 'B8gJV1IhpuegLxdpXFOE', label: 'Kuon (girl, anime-cute)', role: 'casual' },
  ishibashi: { engine: 'eleven', id: 'Mv8AjrYZCBkdsmDHNwcB', label: 'Ishibashi (young man)', role: 'casual' },
  hadou: { engine: 'eleven', id: 'LIisRj2veIKEBdr6KZ5y', label: 'Hadou (young man, casual)', role: 'casual' },
  asahi: { engine: 'eleven', id: 'GKDaBI8TKSBJVhsCLD6n', label: 'Asahi (young man, calm)', role: 'casual' },
}
// Speaking rate: natural is a native speaker's normal pace; slow only when the learner asks.
const AZURE_SPEEDS = { natural: '0%', slow: '-25%', fast: '+12%' }
const ELEVEN_SPEEDS = { natural: 1, slow: 0.8, fast: 1.1 }
// v4 by default: clearly more expressive than v3 with the Japanese Voice Library voices (the learner compared them).
const ELEVEN_MODEL = () => getSetting('eleven.model', 'eleven_v4')
const SAMPLE_RATE = 24000 // both services deliver 24 kHz 16-bit mono PCM, so mixed clips join cleanly
const PAUSE_MS = 450

export class TtsError extends Error {}

// ---------- Settings ----------

export function azureSettings() {
  return { key: getSetting('azure.key', ''), region: getSetting('azure.region', '') }
}
const elevenKey = () => getSetting('eleven.key', '')
export function publicSettings() {
  const { key, region } = azureSettings()
  const ek = elevenKey()
  return {
    region,
    hasKey: !!key,
    keyHint: key ? `…${key.slice(-4)}` : '',
    eleven: { hasKey: !!ek, keyHint: ek ? `…${ek.slice(-4)}` : '', model: ELEVEN_MODEL() },
  }
}
export function saveSettings({ key, region, elevenKey: ek, elevenModel }) {
  if (typeof region === 'string') setSetting('azure.region', region.trim().toLowerCase().replace(/\s+/g, ''))
  if (typeof key === 'string' && key.trim()) setSetting('azure.key', key.trim())
  if (typeof ek === 'string' && ek.trim()) setSetting('eleven.key', ek.trim())
  if (['eleven_v3', 'eleven_v4'].includes(elevenModel)) setSetting('eleven.model', elevenModel)
}

/** How much of the ElevenLabs monthly allowance is used ({ used, limit, resetsAt, tier }), or null without a key. */
export async function elevenUsage() {
  const key = elevenKey()
  if (!key) return null
  const res = await fetch('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new TtsError(`ElevenLabs refused the key (${res.status}).`)
  const s = await res.json()
  return { used: s.character_count, limit: s.character_limit, resetsAt: s.next_character_count_reset_unix ?? null, tier: s.tier }
}

// ---------- Text ----------

const TAGS = /\[[^\]\n]{1,40}\]/g
/** Text as it should be spoken: furigana markup becomes its kanji, markdown marks go. Emotion tags stay (for ElevenLabs). */
export function spoken(text) {
  return String(text ?? '')
    .replace(/\{([^{}|\n]+)\|([^{}|\n]+)\}/g, '$1')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
const withoutTags = (text) => text.replace(TAGS, '').replace(/\s+/g, ' ').trim()
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// ---------- Making clips ----------

/**
 * Makes (or reuses) one clip from one or more lines, each with its own voice, so a dialogue is a single clip.
 * lines: [{ text, voice? }], speed: natural | slow | fast. Returns the clip's file name (served at /api/audio/<file>).
 */
export async function speak(lines, speed = 'natural') {
  const parts = (Array.isArray(lines) ? lines : [lines])
    .map((l) => (typeof l === 'string' ? { text: l } : l))
    .map((l) => ({ text: spoken(l.text), voice: VOICES[String(l.voice ?? '').toLowerCase()] ?? VOICES.nanami }))
    .map((p) => (p.voice.engine === 'azure' ? { ...p, text: withoutTags(p.text) } : p))
    .filter((p) => withoutTags(p.text))
  if (!parts.length) throw new TtsError('Nothing to say.')
  if (parts.every((p) => p.voice.engine === 'azure')) return azureClip(parts, speed)
  return mixedClip(parts, speed)
}

function azureSsml(parts, speed) {
  const rate = AZURE_SPEEDS[speed] ?? AZURE_SPEEDS.natural
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="ja-JP">` +
    parts
      .map((p, i) => `<voice name="${p.voice.id}">${i ? `<break time="${PAUSE_MS}ms"/>` : ''}<prosody rate="${rate}">${xml(p.text)}</prosody></voice>`)
      .join('') +
    `</speak>`
  )
}

async function azureClip(parts, speed) {
  const ssml = azureSsml(parts, speed)
  const file = `${createHash('sha1').update(ssml).digest('hex')}.mp3`
  const path = join(audioDir, file)
  if (existsSync(path)) return file
  writeFileSync(path, await azure(ssml, 'audio-24khz-96kbitrate-mono-mp3'))
  return file
}

/** Lines from both services: each made as raw PCM, joined with short pauses, saved as one WAV. */
async function mixedClip(parts, speed) {
  const model = ELEVEN_MODEL()
  // `pauses`: [short pause] after ！/？ (withPauses); part of the recipe so clips made before it are made again.
  const recipe = JSON.stringify({ model, speed, pauses: 1, lines: parts.map((p) => [p.voice.engine, p.voice.id, p.text]) })
  const file = `${createHash('sha1').update(recipe).digest('hex')}.wav`
  const path = join(audioDir, file)
  if (existsSync(path)) return file
  const pieces = []
  for (const p of parts) {
    pieces.push(p.voice.engine === 'azure' ? await azure(azureSsml([p], speed), 'raw-24khz-16bit-mono-pcm') : await eleven(p, speed, model))
  }
  const pause = Buffer.alloc(Math.round((SAMPLE_RATE * PAUSE_MS) / 1000) * 2)
  const pcm = Buffer.concat(pieces.flatMap((b, i) => (i ? [pause, b] : [b])))
  writeFileSync(path, Buffer.concat([wavHeader(pcm.length), pcm]))
  return file
}

function wavHeader(dataBytes) {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + dataBytes, 4)
  h.write('WAVE', 8)
  h.write('fmt ', 12)
  h.writeUInt32LE(16, 16) // fmt chunk size
  h.writeUInt16LE(1, 20) // PCM
  h.writeUInt16LE(1, 22) // mono
  h.writeUInt32LE(SAMPLE_RATE, 24)
  h.writeUInt32LE(SAMPLE_RATE * 2, 28) // bytes per second
  h.writeUInt16LE(2, 32) // block align
  h.writeUInt16LE(16, 34) // bits per sample
  h.write('data', 36)
  h.writeUInt32LE(dataBytes, 40)
  return h
}

async function azure(ssml, format) {
  const { key, region } = azureSettings()
  if (!key || !region) throw new TtsError('Audio needs Azure Speech: add your key and region in Settings (⚙).')
  let res
  try {
    res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': format, 'User-Agent': 'japanese-studying-app' },
      body: ssml,
      signal: AbortSignal.timeout(60000),
    })
  } catch (err) {
    throw new TtsError(`Could not reach Azure Speech (${err.message}). Check the internet connection and the region in Settings.`)
  }
  if (res.status === 401 || res.status === 403) throw new TtsError('Azure Speech refused the key. Check the key and region in Settings.')
  if (res.status === 429) throw new TtsError('Azure Speech is busy or the free monthly amount is used up. Try again later.')
  if (!res.ok) throw new TtsError(`Azure Speech failed (${res.status}): ${(await res.text()).slice(0, 200)}`)
  return Buffer.from(await res.arrayBuffer())
}

/**
 * ElevenLabs runs straight on after ！ and ？ ("本当？！信じられない！" in one breath). Its own pause cue fixes that within the same
 * recording: "[short pause]" is added after each ！/？ that more speech follows. Not inside quotes (「いいよ！」って stays as is),
 * not at the end, and not where a tag is already written.
 */
export const withPauses = (text) => text.replace(/([！!？?]+)\s*(?=[^！!？?」』）)\s〜ー…\[])/g, '$1 [short pause] ')

async function eleven(part, speed, model) {
  const text = withPauses(part.text)
  const key = elevenKey()
  if (!key) throw new TtsError(`The voice ${part.voice.label} needs ElevenLabs: add your ElevenLabs key in Settings (⚙).`)
  let res
  try {
    res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${part.voice.id}?output_format=pcm_24000`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: model, language_code: 'ja', voice_settings: { speed: ELEVEN_SPEEDS[speed] ?? 1 } }),
      signal: AbortSignal.timeout(90000),
    })
  } catch (err) {
    throw new TtsError(`Could not reach ElevenLabs (${err.message}).`)
  }
  if (!res.ok) {
    const body = await res.text()
    if (res.status === 401) throw new TtsError('ElevenLabs refused the key. Check it in Settings.')
    if (res.status === 402) throw new TtsError(`ElevenLabs needs a paid plan for this voice (${part.voice.label}).`)
    if (/quota|credits|character/i.test(body) && res.status !== 400) throw new TtsError('The ElevenLabs monthly characters are used up.')
    throw new TtsError(`ElevenLabs failed (${res.status}): ${body.slice(0, 200)}`)
  }
  return Buffer.from(await res.arrayBuffer())
}
