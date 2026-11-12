import { useEffect, useRef, useState } from 'react'
import { askTutor } from './api'
import { startRecording, type Recording } from './recorder'

type Assessment = {
  heard: string
  scores: { pronunciation: number | null; accuracy: number | null; fluency: number | null; completeness: number | null }
  words: { word: string; accuracy: number | null; error: string | null }[]
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? res.statusText)
  return data
}

/** What was said in a recording (Japanese speech recognition). */
export const transcribe = (audio: string) => post<{ text: string }>('/api/speech/transcribe', { audio })

/** A record button: click to start, click again to stop. Hands the WAV (base64) to onDone. */
export function MicButton({ onDone, label = '🎤', busyLabel }: { onDone: (audio: string) => Promise<void>; label?: string; busyLabel?: string }) {
  const [state, setState] = useState<'idle' | 'recording' | 'working'>('idle')
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const rec = useRef<Recording | null>(null)

  useEffect(() => {
    if (state !== 'recording') return
    const started = Date.now()
    const t = setInterval(() => setSeconds(Math.round((Date.now() - started) / 1000)), 250)
    return () => clearInterval(t)
  }, [state])
  useEffect(() => () => rec.current?.cancel(), [])

  async function stop() {
    if (!rec.current) return
    setState('working')
    try {
      const { audio } = await rec.current.stop()
      rec.current = null
      await onDone(audio)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setState('idle')
    }
  }

  async function click(e: React.MouseEvent) {
    e.stopPropagation()
    setError(null)
    if (state === 'recording') return stop()
    if (state === 'working') return
    try {
      rec.current = await startRecording()
      rec.current.onLimit(() => stop())
      setSeconds(0)
      setState('recording')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <span className="mic-wrap">
      <button className={`mic ${state}`} onClick={click} title={state === 'recording' ? 'Stop' : 'Record'}>
        {state === 'recording' ? `■ ${seconds}s` : state === 'working' ? (busyLabel ?? '…') : label}
      </button>
      {error && <span className="clip-error">⚠ {error}</span>}
    </span>
  )
}

const tone = (n: number | null) => (n == null ? '' : n >= 85 ? 'good' : n >= 65 ? 'ok' : 'weak')

/** Shadowing: record yourself saying `text`, then see how it was heard and scored. */
export function Shadow({ text }: { text: string }) {
  const [result, setResult] = useState<Assessment | null>(null)
  return (
    <span className="shadow" onClick={(e) => e.stopPropagation()}>
      <MicButton onDone={async (audio) => setResult(await post<Assessment>('/api/speech/assess', { audio, reference: text }))} busyLabel="Scoring…" />
      {result && (
        <span className="shadow-result">
          <span className="sr-head">
            <b>Your pronunciation</b>
            <button className="ghost" onClick={() => setResult(null)} title="Close">
              ×
            </button>
          </span>
          <span className="sr-words" lang="ja">
            {result.words.map((w, i) => (
              <span key={i} className={`sr-word ${w.error ? 'weak' : tone(w.accuracy)}`} title={`${w.accuracy ?? '?'} / 100${w.error ? ` (${w.error})` : ''}`}>
                {w.word}
              </span>
            ))}
          </span>
          <span className="sr-scores">
            {(['pronunciation', 'accuracy', 'fluency', 'completeness'] as const).map((k) => (
              <span key={k} className={tone(result.scores[k])}>
                {k} <b>{result.scores[k] != null ? Math.round(result.scores[k]!) : '–'}</b>
              </span>
            ))}
          </span>
          <span className="muted small">Heard: {result.heard}. Scores are a rough guide; green words were clear, red ones need work.</span>
          <button
            onClick={() =>
              askTutor(
                `I practised saying 「${text}」 and the app scored my pronunciation: ${result.words.map((w) => `${w.word} ${w.accuracy ?? '?'}${w.error ? ` (${w.error})` : ''}`).join(', ')}; overall pronunciation ${Math.round(result.scores.pronunciation ?? 0)}, fluency ${Math.round(result.scores.fluency ?? 0)}. It heard: 「${result.heard}」. What should I work on?`,
              )
            }
          >
            Ask the tutor about it
          </button>
        </span>
      )}
    </span>
  )
}

/** A speaking question's answer: record it; the transcript becomes the answer (graded like a written one). */
export function SpokenAnswer({ value, disabled, onAnswer }: { value: string; disabled: boolean; onAnswer: (text: string) => void }) {
  return (
    <div className="spoken">
      {!disabled && (
        <MicButton
          label={value ? '🎤 Record again' : '🎤 Record your answer'}
          busyLabel="Listening…"
          onDone={async (audio) => onAnswer((await post<{ text: string }>('/api/speech/transcribe', { audio })).text)}
        />
      )}
      <div className={`transcript ${value ? '' : 'muted'}`} lang="ja">
        {value || (disabled ? '(no answer)' : 'Press the microphone, speak, and press again to stop. What was heard appears here.')}
      </div>
    </div>
  )
}
