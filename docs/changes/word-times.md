### Fixed

- **Word times stay exact in long recordings.** Every word was timed about 0.1% too early, half a second after ten minutes and several seconds in a long lecture, so cutting a pause could take the word after it. Holes in a recording's sound moved words as well. Words also last as long as they are spoken now, so their ends are no longer listed as unknown sounds. Transcribe a long recording again to get the exact times.
- **Transcribing an edited recording again takes one pass.** A recording cut into many pieces was read piece by piece.
- **Every word sits on its own sound.** About one word in five was timed partly or fully into the silence beside it. Cutting that silence then took the word out of the transcript and the captions while you could still hear it.
- **Check video** no longer reports a cut in the quiet beside a word as a cut through the word.
