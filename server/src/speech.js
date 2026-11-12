// Listening to the learner (Azure Speech, the same key as the voices; 5 free hours a month on the free tier):
// - assess: they repeat a sentence (shadowing); returns what was heard and pronunciation scores, overall and per word;
// - transcribe: they answer a speaking question; returns the text, which is then graded like a written answer.
// Audio arrives as 16 kHz 16-bit mono WAV (the window records and converts it), at most about a minute.

import { azureSettings } from './tts.js'

export class SpeechError extends Error {}

async function recognize(wav, reference) {
  const { key, region } = azureSettings()
  if (!key || !region) throw new SpeechError('Speaking practice needs Azure Speech: add your key and region in Settings (⚙).')
  const headers = { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000', Accept: 'application/json' }
  if (reference) {
    headers['Pronunciation-Assessment'] = Buffer.from(
      JSON.stringify({ ReferenceText: reference, GradingSystem: 'HundredMark', Granularity: 'Word', Dimension: 'Comprehensive', EnableMiscue: true }),
    ).toString('base64')
  }
  let res
  try {
    res = await fetch(`https://${region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=ja-JP&format=detailed`, {
      method: 'POST',
      headers,
      body: wav,
      signal: AbortSignal.timeout(60000),
    })
  } catch (err) {
    throw new SpeechError(`Could not reach Azure Speech (${err.message}).`)
  }
  if (res.status === 401 || res.status === 403) throw new SpeechError('Azure Speech refused the key. Check it in Settings.')
  if (res.status === 429) throw new SpeechError('Azure Speech is busy or the free monthly amount is used up. Try again later.')
  if (!res.ok) throw new SpeechError(`Azure Speech failed (${res.status}): ${(await res.text()).slice(0, 200)}`)
  const data = await res.json()
  if (data.RecognitionStatus === 'NoMatch' || data.RecognitionStatus === 'InitialSilenceTimeout') throw new SpeechError("Nothing was heard. Check the microphone and speak a little closer.")
  if (data.RecognitionStatus !== 'Success') throw new SpeechError(`Speech recognition: ${data.RecognitionStatus}`)
  return data
}

/** Shadowing: how well the learner said `reference`. Scores are 0-100 and rough: treat them as a guide. */
export async function assess(wav, reference) {
  const data = await recognize(wav, String(reference).slice(0, 500))
  const best = data.NBest?.[0] ?? {}
  return {
    heard: data.DisplayText ?? '',
    scores: { pronunciation: best.PronScore ?? null, accuracy: best.AccuracyScore ?? null, fluency: best.FluencyScore ?? null, completeness: best.CompletenessScore ?? null },
    words: (best.Words ?? []).map((w) => ({
      word: w.Word,
      accuracy: w.AccuracyScore ?? w.PronunciationAssessment?.AccuracyScore ?? null,
      error: (w.ErrorType ?? w.PronunciationAssessment?.ErrorType ?? 'None') === 'None' ? null : (w.ErrorType ?? w.PronunciationAssessment?.ErrorType),
    })),
  }
}

/** A spoken answer as text. */
export async function transcribe(wav) {
  const data = await recognize(wav, null)
  return { text: data.DisplayText ?? '' }
}
