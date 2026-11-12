import { useEffect, useState } from 'react'
import { settingsApi, type ElevenUsage, type Limits, type LimitWindow, type Settings } from './api'

const FORMAL_SAMPLES = ['いらっしゃいませ。こちらのシャツは三千円でございます。']
const CASUAL_SAMPLES = ['[pouting] え〜、うそじゃないよ！本当だってば！', '[hesitant] うーん…ちょっと高いですね…']
import { AudioClip } from './AudioClip'
import { PhoneAccess } from './PhoneAccess'

const resetIn = (at: number | null) => {
  if (!at) return ''
  const mins = Math.round((at * 1000 - Date.now()) / 60000)
  if (mins <= 0) return 'resets now'
  if (mins < 60) return `resets in ${mins} min`
  if (mins < 48 * 60) return `resets in ${Math.floor(mins / 60)} h ${mins % 60} min`
  return `resets ${new Date(at * 1000).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`
}
const pct = (w: LimitWindow | null) => (w?.utilization != null ? Math.round(w.utilization * 100) : null)
const level = (p: number | null) => (p == null ? '' : p >= 90 ? 'high' : p >= 70 ? 'mid' : 'low')

/** The two bars at the bottom of the side rail: this 5-hour session and this week. */
export function UsageMeter({ limits, onClick }: { limits: Limits; onClick: () => void }) {
  const rows: [string, LimitWindow | null][] = [
    ['5h', limits?.session ?? null],
    ['Wk', limits?.week ?? null],
  ]
  const title = limits
    ? `Claude plan usage: session ${pct(limits.session) ?? '?'}% (${resetIn(limits.session?.resetsAt ?? null)}), week ${pct(limits.week) ?? '?'}% (${resetIn(limits.week?.resetsAt ?? null)})`
    : 'Claude plan usage: not known yet (shown after the first reply)'
  return (
    <button className="usage-meter" onClick={onClick} title={title}>
      {rows.map(([label, w]) => (
        <span key={label} className="usage-row">
          <span className="usage-label">{label}</span>
          <span className="usage-bar">
            <span className={`usage-fill ${level(pct(w))}`} style={{ width: `${pct(w) ?? 0}%` }} />
          </span>
        </span>
      ))}
    </button>
  )
}

export function SettingsPage({ limits, onLimits, remote, active }: { limits: Limits; onLimits: (l: Limits) => void; remote: boolean; active: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [key, setKey] = useState('')
  const [region, setRegion] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [voice, setVoice] = useState('nanami')
  const [elevenKey, setElevenKey] = useState('')
  const [elevenUsage, setElevenUsage] = useState<ElevenUsage>(null)

  const loadUsage = () =>
    settingsApi
      .elevenUsage()
      .then(setElevenUsage)
      .catch(() => setElevenUsage(null))
  useEffect(() => {
    settingsApi.get().then((s) => {
      setSettings(s)
      setRegion(s.azure.region)
      if (s.azure.eleven.hasKey) loadUsage()
    })
  }, [])

  async function saveEleven(change: { elevenKey?: string; elevenModel?: string }) {
    setBusy('eleven')
    setError(null)
    try {
      const azure = await settingsApi.saveAzure(change)
      setSettings((s) => (s ? { ...s, azure } : s))
      setElevenKey('')
      await loadUsage()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function save() {
    setBusy('save')
    setError(null)
    setNote(null)
    try {
      const azure = await settingsApi.saveAzure({ region, ...(key.trim() ? { key } : {}) })
      setSettings((s) => (s ? { ...s, azure } : s))
      setKey('')
      setNote('Saved. Try a voice below to check it works.')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function refresh() {
    setBusy('limits')
    setError(null)
    try {
      onLimits(await settingsApi.refreshLimits())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="settings-page">
      <header className="bar">
        <h2>Settings</h2>
      </header>
      <div className="settings-body">
        <PhoneAccess remote={remote} active={active} />

        <section className="card">
          <h3>Claude plan usage</h3>
          <p className="muted small">Your Claude subscription's limits, as reported with each reply (the same numbers as in Claude's own usage page).</p>
          {[
            ['Current session (5 hours)', limits?.session ?? null],
            ['This week', limits?.week ?? null],
          ].map(([label, w]) => {
            const p = pct(w as LimitWindow | null)
            return (
              <div key={label as string} className="limit-row">
                <div className="limit-label">
                  <span>{label as string}</span>
                  <span className="muted small">
                    {p == null ? 'not known yet' : `${p}% used`} {resetIn((w as LimitWindow | null)?.resetsAt ?? null) && `· ${resetIn((w as LimitWindow | null)!.resetsAt)}`}
                  </span>
                </div>
                <div className="limit-bar">
                  <span className={`usage-fill ${level(p)}`} style={{ width: `${p ?? 0}%` }} />
                </div>
              </div>
            )
          })}
          <div className="row">
            <button disabled={!!busy} onClick={refresh} title="Asks the smallest model for one word, just to read the current numbers">
              {busy === 'limits' ? 'Checking…' : 'Check now'}
            </button>
            {limits?.at && <span className="muted small">Last updated {new Date(limits.at).toLocaleTimeString()}</span>}
          </div>
        </section>

        {!remote && (
        <>
        <section className="card">
          <h3>Voices (Azure Speech)</h3>
          <p className="muted small">
            Audio clips in replies, tests and exercises are made with Azure's Japanese neural voices. Clips are kept, so each is made only
            once. {settings?.azure.hasKey ? `A key is saved (${settings.azure.keyHint}).` : 'No key yet.'}
          </p>
          <label className="field">
            <span>Key</span>
            <input type="password" value={key} placeholder={settings?.azure.hasKey ? 'Leave empty to keep the saved key' : 'Paste KEY 1 from your Speech resource'} onChange={(e) => setKey(e.target.value)} />
          </label>
          <label className="field">
            <span>Region</span>
            <input value={region} placeholder="e.g. eastus, japaneast, westeurope" onChange={(e) => setRegion(e.target.value)} />
          </label>
          <div className="row">
            <button className="primary" disabled={!!busy || (!key.trim() && region === settings?.azure.region)} onClick={save}>
              {busy === 'save' ? 'Saving…' : 'Save'}
            </button>
            {note && <span className="good small">{note}</span>}
          </div>
        </section>

        <section className="card">
          <h3>Expressive voices (ElevenLabs)</h3>
          <p className="muted small">
            Native Japanese voices for informal and emotional speech (friends, classmates, a hesitant customer). Claude writes emotion tags
            like [annoyed] into those lines. Formal speech stays on Azure. Each clip is made once, so characters are only used when something
            new is recorded. {settings?.azure.eleven.hasKey ? `A key is saved (${settings.azure.eleven.keyHint}).` : 'No key yet.'}
          </p>
          {elevenUsage && (
            <div className="limit-row">
              <div className="limit-label">
                <span>Characters this month ({elevenUsage.tier})</span>
                <span className="muted small">
                  {elevenUsage.used.toLocaleString()} / {elevenUsage.limit.toLocaleString()}
                  {elevenUsage.resetsAt ? ` · resets ${new Date(elevenUsage.resetsAt * 1000).toLocaleDateString()}` : ''}
                </span>
              </div>
              <div className="limit-bar">
                <span className={`usage-fill ${level(Math.round((elevenUsage.used / Math.max(elevenUsage.limit, 1)) * 100))}`} style={{ width: `${Math.min(100, (elevenUsage.used / Math.max(elevenUsage.limit, 1)) * 100)}%` }} />
              </div>
            </div>
          )}
          <label className="field">
            <span>Key</span>
            <input type="password" value={elevenKey} placeholder={settings?.azure.eleven.hasKey ? 'Leave empty to keep the saved key' : 'Paste your ElevenLabs API key (sk_…)'} onChange={(e) => setElevenKey(e.target.value)} />
          </label>
          <label className="field">
            <span>Model</span>
            <select value={settings?.azure.eleven.model ?? 'eleven_v4'} onChange={(e) => saveEleven({ elevenModel: e.target.value })}>
              <option value="eleven_v3">Eleven v3</option>
              <option value="eleven_v4">Eleven v4</option>
            </select>
          </label>
          <div className="row">
            <button className="primary" disabled={!!busy || !elevenKey.trim()} onClick={() => saveEleven({ elevenKey })}>
              {busy === 'eleven' ? 'Saving…' : 'Save'}
            </button>
          </div>
        </section>

        </>
        )}
        <section className="card">
          <h3>Try a voice</h3>
          <div className="row voice-test">
            <select value={voice} onChange={(e) => setVoice(e.target.value)}>
              <optgroup label="Formal (Azure)">
                {settings?.voices
                  .filter((v) => v.engine === 'azure')
                  .map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="Casual, expressive (ElevenLabs)">
                {settings?.voices
                  .filter((v) => v.engine === 'eleven')
                  .map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
              </optgroup>
            </select>
          </div>
          <div className="row">
            {(settings?.voices.find((v) => v.id === voice)?.engine === 'eleven' ? CASUAL_SAMPLES : FORMAL_SAMPLES).map((text) => (
              <AudioClip key={voice + text} load={() => settingsApi.tts([{ voice, text }])}>
                <span lang="ja">{text.replace(/\[[^\]]+\]\s*/g, '')}</span>
              </AudioClip>
            ))}
          </div>
        </section>
        {error && <div className="error">⚠ {error}</div>}
      </div>
    </div>
  )
}
