// The Help page: every page and button, with examples. Keep it current when a button is added or changed.

const SECTIONS: { title: string; items: [string, string][] }[] = [
  {
    title: '先生 Tutor',
    items: [
      ['Chat', 'Ask anything about Japanese, or write Japanese to get it corrected. Example: “Check my sentence: きのう図書館に勉強しました。”'],
      ['+ New chat', 'Starts a fresh conversation. The tutor still knows your profile and recent mistakes (see Progress).'],
      ['✎ / × beside a chat', 'Rename or delete that chat.'],
      ['Japan Guide tag', 'A chat Japan Guide asked the tutor for (e.g. practice for a situation you read about there). It works like any other chat: reply in it here. Anki changes from it still wait for your approval.'],
      ['振仮名', 'Shows or hides the readings above kanji. When hidden, hover a word to see its reading.'],
      ['▶ clips in replies', 'Play the Japanese. ↺ restarts, 1× / 0.75× slows it down. “Show text” reveals listening practice. Dialogue clips play the whole conversation.'],
      ['🎤 on a clip', 'Shadowing: press it, repeat the sentence, press again. You see how each word was heard (green clear, yellow so-so, red needs work) and overall scores. The scores are a rough guide. “Ask the tutor about it” sends them to the tutor for advice.'],
      ['🎤 in the message box', 'Speak instead of typing: press it, say something in Japanese, press again. What was heard appears in the box as 🎤「…」. Check it (fix a misheard word, add a question), then send. 先生 judges your words and grammar as speaking practice; it can’t hear your accent (for that, use the 🎤 on an audio clip).'],
      ['📎 / paste / drop pictures', 'Send screenshots or photos with your message (up to 10): paste with Ctrl+V, drop them on the message box, or pick them with 📎. Remove one with its ×. Example: paste your Genki vocabulary pages and write “add the words I don’t have in Anki yet”. The tutor checks your decks and proposes only the missing ones.'],
      ['Copy', 'Copies the reply without the reading markup.'],
      ['✿ Thinking… / Writing… 12s', 'Under the reply while the tutor works: what it is doing right now (thinking, writing, searching Anki…) and for how long. The 先生 button shows a red dot meanwhile, also when you are on another tab.'],
      ['● lines in a reply', 'What the tutor looked up or did (searched Anki, read a chapter…), shown at the point in the reply where it did it.'],
      ['Stop', 'Stops the reply being written. (Closing the window or losing the phone’s connection does not: the reply is finished and saved, and shows up when you open the chat again. The app waits for it before it closes.)'],
      ['Requests that do things', '“Make me a test on Lesson 5 with a listening part” (Tests tab), “Make me a て-form exercise” (Practice tab), “Add 食べ物 words from this chat to Anki” (an approval card appears), “I’m on Lesson 7 now” (saved to your profile).'],
    ],
  },
  {
    title: '試験 Tests',
    items: [
      ['The list', 'Tests the tutor made. A red dot means new or newly corrected; the number on the Tests button counts them.'],
      ['Answering', 'Type answers whenever you like. They save as you type, so you can write on paper first and type them in later.'],
      ['Start (timed tests)', 'A timed test (e.g. a JLPT-style mock) starts its clock when you press Start, and is handed in by itself when time is up.'],
      ['Hand in for correction', 'Multiple choice and exact answers are checked at once by the app; Claude corrects the rest. You get a score, feedback on each question, the right answers, and the listening script.'],
      ['Listening audio', 'Recorded once, when the test is made, so it always sounds the same.'],
      ['Speaking questions', 'Press “Record your answer”, speak, press again. What was heard becomes your answer (record again to replace it). Claude judges what you said, not how the recognizer spelled it.'],
      ['Delete', 'Removes the test (your mistakes from it stay on the Progress page).'],
    ],
  },
  {
    title: '練習 Practice',
    items: [
      ['Check', 'Checks one question now, so you can learn as you go. “Check again” after fixing it.'],
      ['💬 Ask Claude', 'Always there. Click a question first, then ask (“what does 帰る mean?”). Claude sees that question and its answer, but won’t give it away unless you ask.'],
    ],
  },
  {
    title: '進歩 Progress',
    items: [
      ['About you', 'Your current lesson and notes the tutor keeps (goals, what you struggle with). You can edit them; Save keeps your changes.'],
      ['Mistakes', 'Every wrong answer from tests and exercises. Tick some, then:'],
      ['Make Anki cards', 'Asks the tutor to propose cards for them (you approve them on the Anki page as usual).'],
      ['Make an exercise', 'Asks the tutor for a new exercise on exactly those points.'],
      ["I've got it now", 'Moves them to “Got it”. Answering the same question right later does this by itself.'],
      ['How it’s going', 'Accuracy by kind of question (weakest first) and your test scores over time. Hover a bar for details; “As a table” lists the numbers.'],
    ],
  },
  {
    title: '本棚 Library',
    items: [
      ['+ Add books', 'Import EPUB, PDF (with real text) or TXT files, or drop them on the page. The tutor can then search and quote them.'],
      ['Search', 'Finds words in all books, or in the open book. Click a result to jump to it.'],
      ['振仮名 in the reader', 'Shows readings above kanji in the book text.'],
      ['Click a word', 'Shows its reading and meaning, with buttons to ask the tutor about it or to make an Anki card.'],
    ],
  },
  {
    title: '暗記 Anki',
    items: [
      ['Waiting for approval', 'Changes the tutor proposed. Edit fields if you like, then Approve (all) or Reject (all). Nothing changes in Anki before you approve.'],
      ['On approval', 'The affected decks are backed up first, then changed, then synced with AnkiWeb. If Anki is closed, the app opens it.'],
      ['Undo', 'Reverses an applied proposal (after another backup).'],
      ['Sync now / Open Anki', 'Sync with AnkiWeb by hand / start Anki.'],
    ],
  },
  {
    title: 'On the phone',
    items: [
      ['Setting it up', 'On the computer: Settings › Phone access (or File › Phone access…). Set a phone password, press “Pass the app on to the phone”, and tick “Keep running for the phone” if you want it reachable when the window is closed or after a restart (Windows asks for permission once).'],
      ['On the phone', 'Open the address shown there (https://….ts.net:8443/) in Chrome, sign in once, then Chrome menu › Add to Home screen. Everything works the same as on the computer.'],
      ['☰ (phone)', 'Opens the list for the page you’re on: chats, tests, books…'],
      ['No connection strip', 'Appears when the phone can’t reach the computer (no signal, computer off). What you type is kept; it goes away by itself.'],
      ['Signed-in devices', 'Listed in Settings › Phone access on the computer. Sign one out there; it needs the password again.'],
      ['Quit completely', 'File › Quit completely closes the app and also stops it for the phone until the window opens again (or the computer restarts, if it starts with the computer).'],
      ['Anki from the phone', 'Works while Anki is open on the computer. The phone can’t open Anki by itself.'],
    ],
  },
  {
    title: 'Side rail',
    items: [
      ['5h / Wk bars', 'How much of your Claude plan is used: this 5-hour session and this week. Green, then yellow from 70%, red from 90%. Click for details.'],
      ['⚙ Settings', 'Voice keys (Azure, ElevenLabs), the ElevenLabs model and characters left, Claude usage, and a voice tester.'],
      ['?', 'This page.'],
      ['Rebuild banner', 'When the app’s code has changed since it was built, a banner offers “Rebuild and restart”.'],
    ],
  },
]

export function HelpPage({ onDebug }: { onDebug: () => void }) {
  return (
    <div className="settings-page">
      <header className="bar">
        <h2>Help</h2>
      </header>
      <div className="settings-body">
        {SECTIONS.map((s) => (
          <section key={s.title} className="card help">
            <h3>{s.title}</h3>
            <dl>
              {s.items.map(([term, text]) => (
                <div key={term} className="help-item">
                  <dt>{term}</dt>
                  <dd>{text}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="muted small">
          Maintenance (backups, folders, re-recording audio) lives on the{' '}
          <button className="link" onClick={onDebug}>
            Debug page
          </button>
          .
        </p>
      </div>
    </div>
  )
}
