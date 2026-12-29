# Plugins

Extra features an admin adds with one click under **Config > Plugins**. Each is on
its own: added, run and removed separately, and neither needs the other.

| Plugin | Id | What it does |
| --- | --- | --- |
| Read with audio | `read-along` | The sentence being narrated lights up in the ebook reader |
| Audio to text | `audio-text` | Writes an ebook for an audiobook that has none |

They fit together through the library: Audio to text saves a normal EPUB next to
the audiobook, and Read with audio treats it like any other ebook.

## What plugins share

- **Add** makes sure the server has lasting access to the library (creating an
  AudiobookShelf API key named `hearthshelf-service:...` for the admin who clicked
  if it has none), downloads pinned, checksum-verified files, and starts the
  plugin's job. **Remove** stops the job and deletes the download; results stay.
- The programs are not part of HearthShelf. Each server downloads them from their
  own projects and runs them as separate processes at the lowest CPU priority, with
  none of the server's keys in their environment (`server/lib/pluginTool.js`).
- They need glibc, which Alpine lacks, so the image carries a small copy in
  `/usr/local/lib/hearthshelf/glibc` that is used only to start them.
- Books are read through AudiobookShelf (`server/lib/pluginBooks.js`). Audio comes
  straight from disk when the server can see the same path as AudiobookShelf (the
  all-in-one image), otherwise it is copied first, one book at a time.
- Whether a plugin is added, and how each book went, is a small `.state.json`
  (`server/lib/pluginState.js`).
- An admin chooses which books it works on by itself and when (`HSPluginChoices` in
  core): every book, ones listened to in the last 30 days, ones added from now on, and
  set hours by the server's clock. Outside those hours the job stops and a timer starts
  it again (`startIn` in `server/lib/pluginState.js`).
- What a plugin did to each book, and when, is its **History** (`note` in
  `pluginState.js`, the last 300 events). A book cut off by a restart is told too.
- Only English for now.

API: `/hs/plugins` (admin only), see `server/routes/plugins.js`. To add a plugin:
a tool module, a state, a job in `server/jobs/registry.js` with the same id, an
entry in `PLUGINS` there, and its wording in `@hearthshelf/core` (`src/lib/plugins.ts`),
which every app shares.

## Read with audio

For every book with both an EPUB and audio unless the admin narrows it down, books being
listened to first. Looks for new books every hour. A book it already did is done again
when its files change, whatever the settings say. A book takes minutes, so the one under
way is finished when the hours are over.

The aligner uses every core it finds. **Processor use** limits it to a quarter or half of
them (`taskset`), for less heat and noise; the lowest priority already lets everything
else go first.

`server/jobs/readAlongSync.js` runs three steps, then
deletes its working files:

| Step | What happens |
| --- | --- |
| Preparing | Copies the EPUB and tags every sentence in the copy |
| Listening | A speech model turns the audio into letter probabilities |
| Matching | Lines those up with the sentences |

`server/lib/readAlongConvert.js` turns the result into character ranges of the
original ebook, saved by `server/lib/readAlongStore.js` and served to the readers at
`/hs/readalong/:itemId`. `GET /hs/readalong` lists the books that have them, which the apps mark
with a gold book. While listening, the page opens beside the player on a computer and in
place of the cover on a phone. Library files are never changed. If fewer than half the
sentences are heard, the book is reported as "not the same text" instead of being
highlighted wrongly.

The program is `estie` from the
[Storyteller project](https://gitlab.com/storyteller-platform/storyteller), GPL-3.0.
The speech model is
[Citrinet 256](https://huggingface.co/nvidia/stt_en_citrinet_256_ls) by NVIDIA,
[CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/); it runs on the CPU and no
NVIDIA hardware is involved. `scripts/readalong-model/convert.py` changes it into
the letter-based form the aligner needs, and always produces the same bytes. We host
the result in
[readalong-models](https://github.com/HearthShelf/readalong-models); the licence asks
for credit and a note that it was changed, shown on the Plugins page and stored
inside the file. Another language needs its own entry in `MODELS` in
`server/lib/readAlongTool.js`; the book's language picks the model.

The aligner thinks it is running its own `quartznet15x5` model, because that is the
only letter-based kind it knows. If our file is missing it quietly downloads the
original, so `installTool` always writes the files that stop it.

## Audio to text

Listening for whole words takes many times longer than matching known text, so the
admin decides what it does (Config > Plugins, `HSAudioTextSettings` in core):

| Setting | Default | Meaning |
| --- | --- | --- |
| `listening` | on | Books someone listened to in the last 30 days |
| `future` | off | Books added after it was turned on |
| `all` | off | Every audiobook without an ebook, now and later |
| `hours` | any time | Only between two server times; can run past midnight |
| `atOnce` | 1 | Up to 4, limited by the server's memory and cores |
| `device` | auto | The graphics card when there is a usable one, or always one of the two |
| `replace` | on | Delete ours when the real EPUB arrives |

**Convert all** does every book there is at that moment, once. **Make an ebook** on a
book's page does one book next, whatever the settings and hours say.

`server/jobs/audioText.js` decides every few seconds what should be worked on
(`server/lib/audioTextPick.js`): asked-for books, then ones being listened to, then
the rest, newest first. A book that loses its turn stops at once and later goes on
from there (`server/lib/audioTextPartial.js`); a restart loses about a minute.

An ebook that was written and later deleted is not made again unless asked for.

| File | What it does |
| --- | --- |
| `server/lib/audioTextAudio.js` | Cuts the audio into 15 to 30 second pieces at quiet spots |
| `server/lib/audioTextTool.js` | Runs the speech program on them |
| `server/lib/audioTextCard.js` | Finds a graphics card, and what it needs |
| `server/lib/audioTextWrite.js` | Words to paragraphs (by pauses), chapters (the audiobook's own) and an EPUB |
| `server/lib/audioTextLibrary.js` | Saves `<Title> (from audio).epub` in the book's folder |
| `server/lib/audioTextReplace.js` | Swaps ours for the real EPUB |

### On a graphics card

An NVIDIA card does this more than ten times faster than a server's processor. HearthShelf
has to be given access to it: `--runtime=nvidia` (or `--gpus all`) with
`NVIDIA_VISIBLE_DEVICES=all` and `NVIDIA_DRIVER_CAPABILITIES=compute,utility`. It then
needs about 2.6 GB of free memory on the card, driver 525 or newer, and a 3 GB download
(6 GB of disk while unpacking) that is only made when the card will be used. That
includes NVIDIA's own libraries, under NVIDIA's license.

With `auto`, a card that is missing, too full or fails means the processor does the work,
and the card is tried again within the hour. With `gpu`, books wait for the card. A book
that changes over keeps what it has. The speech program itself falls back to the
processor without saying so when the card does not work, which would take days with the
card's model, so `transcribe` watches for that and stops it.

Saving adds one new file and never replaces one. It goes through AudiobookShelf's own
upload when that leads back to the same folder, and is written directly when it does
not and the server can see the library. A single loose audio file without a folder of
its own is refused. When Read with audio is added too, it is started right after.

When the real EPUB turns up in the same folder, AudiobookShelf would go on using ours,
because it keeps the ebook it found first. The hourly run makes the real one the book's
ebook and deletes ours, and Read with audio then matches the new one. It only deletes a
file that carries our mark for that very book and has not been edited, and only after
checking that the real one opens and is in use. PDFs and locked EPUBs do not count.

Measured 2026-12-29 on 10 minutes from the middle of each of 12 books (8 authors, 19,400
words): 96.4% of the words match the published ebook, from 94.7% to 98.6% per book. Part of
the rest is the narrator departing from the text, or spacing. Names are the weak spot, there are
no quotation marks, and paragraphs are guesses. A page at the front says how the text
was made.

The program is [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), Apache-2.0. The
speech model is
[Parakeet TDT 0.6B v2](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2) by NVIDIA,
CC-BY 4.0, in sherpa-onnx's own packaging.
