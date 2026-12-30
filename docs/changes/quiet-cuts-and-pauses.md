### Changed

- **Shorten pauses** measures the quiet in the sound itself, so it also finds short pauses and those the transcript hides inside a word. A pause inside a sentence gets short, one after a sentence a little longer, and a new topic keeps a real rest. Nothing gets longer than you recorded it, and no two words are ever glued together.
- Cutting words moves each cut to the quiet spot between the words that stay, and never through a breath in a pause. Cutting the start or the end also takes the silence beside it, down to a short lead.
- Connected agents can set the pause length for each place and see any pause that stayed longer than asked. `speech.checkCuts` gives a ready fix for a damaged cut and lists words that were probably only misheard apart from them.
- Adding a pause measures the quiet that is already there in the same way, so asking for one second twice adds nothing the second time.
