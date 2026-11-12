import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Shadow } from './Speaking'

// Only one clip plays at a time: starting one pauses the one before.
let playing: HTMLAudioElement | null = null

/**
 * An inline audio clip: play / pause, restart, and a slower speed. The clip is made (or fetched from the cache) only on the first
 * play, through `load`. With `hidden`, the text stays covered until revealed (listening practice).
 */
// shadow: the sentence the learner can repeat into the microphone to have their pronunciation scored.
export function AudioClip({ load, children, hidden = false, label, shadow }: { load: () => Promise<{ url: string }>; children?: ReactNode; hidden?: boolean; label?: string; shadow?: string }) {
  const audio = useRef<HTMLAudioElement | null>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused' | 'ended'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [slow, setSlow] = useState(false)
  const [progress, setProgress] = useState(0)
  const [shown, setShown] = useState(!hidden)

  useEffect(() => () => audio.current?.pause(), [])

  async function toggle() {
    setError(null)
    if (state === 'playing') return audio.current?.pause()
    if (!audio.current) {
      setState('loading')
      try {
        const { url } = await load()
        const a = new Audio(url)
        a.preservesPitch = true
        a.playbackRate = slow ? 0.75 : 1
        a.onplay = () => setState('playing')
        a.onpause = () => setState((s) => (s === 'playing' ? 'paused' : s))
        a.onended = () => {
          setState('ended')
          setProgress(1)
        }
        a.ontimeupdate = () => setProgress(a.duration ? a.currentTime / a.duration : 0)
        audio.current = a
      } catch (e) {
        setState('idle')
        setError((e as Error).message)
        return
      }
    }
    const a = audio.current
    if (playing && playing !== a) playing.pause()
    playing = a
    if (state === 'ended') a.currentTime = 0
    a.play().catch((e) => setError(e.message))
  }

  function restart() {
    const a = audio.current
    if (!a) return toggle()
    if (playing && playing !== a) playing.pause()
    playing = a
    a.currentTime = 0
    a.play().catch((e) => setError(e.message))
  }

  function toggleSpeed() {
    setSlow((s) => {
      if (audio.current) audio.current.playbackRate = s ? 1 : 0.75
      return !s
    })
  }

  return (
    <span className={`clip ${state} ${error ? 'failed' : ''}`} title={error ?? undefined}>
      <span className="clip-progress" style={{ width: `${Math.round(progress * 100)}%` }} />
      <button className="clip-play" onClick={toggle} aria-label={state === 'playing' ? 'Pause' : 'Play'}>
        {state === 'loading' ? '…' : state === 'playing' ? '❚❚' : '▶'}
      </button>
      {state !== 'idle' && state !== 'loading' && (
        <button className="clip-btn" onClick={restart} aria-label="Restart" title="Restart">
          ↺
        </button>
      )}
      <button className={`clip-btn speed ${slow ? 'on' : ''}`} onClick={toggleSpeed} title={slow ? 'Playing at 0.75× (click for normal speed)' : 'Normal speed (click for 0.75×)'}>
        {slow ? '0.75×' : '1×'}
      </button>
      {shadow && <Shadow text={shadow} />}
      {children != null &&
        (shown ? (
          <span className="clip-text">{children}</span>
        ) : (
          <button className="clip-reveal" onClick={() => setShown(true)} title="Show the text">
            {label ?? 'Show text'}
          </button>
        ))}
      {children == null && label && <span className="clip-text muted">{label}</span>}
      {error && <span className="clip-error">⚠ {error}</span>}
    </span>
  )
}
