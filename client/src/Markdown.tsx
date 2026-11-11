import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'

// Furigana markup from the tutor: {漢字|かんじ} → <ruby>漢字<rt>かんじ</rt></ruby>. Code spans and blocks are left alone.
const FURIGANA = /\{([^{}|\n]+)\|([^{}|\n]+)\}/g
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function withFurigana(text: string) {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) => (i % 2 ? part : part.replace(FURIGANA, (_, base, reading) => `<ruby>${escape(base)}<rt>${escape(reading)}</rt></ruby>`)))
    .join('')
}

/** Plain text with the furigana markup removed (for copying). */
export const stripFurigana = (text: string) => text.replace(FURIGANA, '$1')

// Only safe HTML survives (no scripts, no event handlers); ruby is allowed for furigana.
const schema = { ...defaultSchema, tagNames: [...(defaultSchema.tagNames ?? []), 'ruby', 'rt', 'rp'] }

export function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, [rehypeSanitize, schema]]}>
        {withFurigana(text)}
      </ReactMarkdown>
    </div>
  )
}
