import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import { settingsApi } from './api'
import { AudioClip } from './AudioClip'

// Furigana markup from the tutor: {漢字|かんじ} → <ruby>漢字<rt>かんじ</rt></ruby>.
const FURIGANA = /\{([^{}|\n]+)\|([^{}|\n]+)\}/g
// Audio markup: {{say|text}}, {{listen|text}} (text hidden), optionally with a voice and speed: {{say:keita:slow|text}}.
const AUDIO = /\{\{(say|listen)((?::[a-z]+){0,2})\|([^{}\n]+?)\}\}/g
// A whole dialogue as one clip, one voice per character: {{dialogue|keita(田中):おはよう。|nanami(メアリー):おはようございます。}}
// ({{listen-dialogue|…}} hides the text). The name in brackets is optional.
const DIALOGUE = /\{\{(dialogue|listen-dialogue)\|([^{}\n]+?)\}\}/g
const LINE = /^\s*([a-z]+)(?:\s*[(（]([^)）]+)[)）])?\s*[:：]\s*(.+?)\s*$/
// Emotion tags for the voice ([annoyed] …): heard, not shown.
const TAGS = /\[[^\]\n]{1,40}\]\s*/g
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function dialogueHtml(mode: string, body: string) {
  const lines = body
    .split('|')
    .map((part) => part.match(LINE))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => ({ voice: m[1], speaker: m[2]?.trim() || '', text: m[3].replace(FURIGANA, '$1') }))
  if (!lines.length) return escape(body)
  const shown = lines.map((l) => `<b>${escape(l.speaker || l.voice)}</b>：${escape(l.text.replace(TAGS, ''))}`).join('<br>')
  return `<span class="tts dialogue" data-mode="${mode === 'dialogue' ? 'say' : 'listen'}" data-lines="${escape(JSON.stringify(lines))}">${shown}</span>`
}

/** Turns the tutor's markup into HTML: audio clips first (their text may not hold furigana), then furigana. Code is left alone. */
export function withMarkup(text: string) {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(DIALOGUE, (_, mode: string, body: string) => dialogueHtml(mode, body))
            .replace(AUDIO,(_, mode: string, opts: string, said: string) => {
              const [voice = '', speed = ''] = opts.split(':').filter(Boolean).reduce<string[]>((acc, o) => {
                if (['slow', 'fast', 'natural'].includes(o)) acc[1] = o
                else acc[0] = o
                return acc
              }, [])
              const plain = said.replace(FURIGANA, '$1').trim()
              return `<span class="tts" data-mode="${mode}" data-voice="${escape(voice)}" data-speed="${escape(speed)}" data-text="${escape(plain)}">${escape(plain.replace(TAGS, ''))}</span>`
            })
            .replace(FURIGANA, (_, base, reading) => `<ruby>${escape(base)}<rt>${escape(reading)}</rt></ruby>`),
    )
    .join('')
}

/** Plain text with the markup removed (for copying). */
export const stripFurigana = (text: string) =>
  text
    .replace(DIALOGUE, (_, _m: string, body: string) => body.split('|').map((p) => p.replace(/^\s*[a-z]+\s*/, '').replace(/^[(（]([^)）]+)[)）]\s*/, '$1')).join('\n'))
    .replace(AUDIO, '$3')
    .replace(FURIGANA, '$1')

// Only safe HTML survives (no scripts, no event handlers); ruby is allowed for furigana, and the audio placeholders.
const schema = {
  ...defaultSchema,
  // u: JLPT-style questions underline the word being asked about.
  tagNames: [...(defaultSchema.tagNames ?? []), 'ruby', 'rt', 'rp', 'span', 'u'],
  attributes: {
    ...defaultSchema.attributes,
    span: [['className', 'tts', 'dialogue'], 'dataMode', 'dataVoice', 'dataSpeed', 'dataText', 'dataLines'],
  },
}

type SpanProps = { className?: string; children?: React.ReactNode; [k: string]: unknown }

function Span({ className, children, ...props }: SpanProps) {
  if (!String(className ?? '').split(' ').includes('tts')) return <span className={className}>{children}</span>
  if (props['data-lines']) {
    let lines: { voice: string; text: string }[] = []
    try {
      lines = JSON.parse(String(props['data-lines']))
    } catch {
      // malformed: plays nothing
    }
    const hidden = props['data-mode'] === 'listen'
    return (
      <span className="dialogue-clip">
        <AudioClip load={() => settingsApi.tts(lines.map((l) => ({ voice: l.voice, text: l.text })))} hidden={hidden} label={hidden ? 'Show the dialogue' : 'Dialogue'}>
          <span lang="ja" className="dialogue-text">
            {children}
          </span>
        </AudioClip>
      </span>
    )
  }
  const text = String(props['data-text'] ?? '')
  const voice = String(props['data-voice'] ?? '') || undefined
  const speed = String(props['data-speed'] ?? '') || 'natural'
  const hidden = props['data-mode'] === 'listen'
  return (
    <AudioClip load={() => settingsApi.tts([{ text, voice }], speed)} hidden={hidden} label={hidden ? 'Show text' : undefined} shadow={hidden ? undefined : text.replace(TAGS, '')}>
      <span lang="ja">{children}</span>
    </AudioClip>
  )
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, [rehypeSanitize, schema]]} components={{ span: Span as never }}>
        {withMarkup(text)}
      </ReactMarkdown>
    </div>
  )
}
