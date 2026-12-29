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
- Only English for now.

API: `/hs/plugins` (admin only), see `server/routes/plugins.js`. To add a plugin:
a tool module, a state, a job in `server/jobs/registry.js` with the same id, an
entry in `PLUGINS` there, and its wording in `@hearthshelf/core` (`src/lib/plugins.ts`),
which every app shares.

## Read with audio

For every book with both an EPUB and audio, books being read now first. Looks for new
or changed books every hour. `server/jobs/readAlongSync.js` runs three steps, then
deletes its working files:

| Step | What happens |
| --- | --- |
| Preparing | Copies the EPUB and tags every sentence in the copy |
| Listening | A speech model turns the audio into letter probabilities |
| Matching | Lines those up with the sentences |

`server/lib/readAlongConvert.js` turns the result into character ranges of the
original ebook, saved by `server/lib/readAlongStore.js` and served to the readers at
`/hs/readalong/:itemId`. Library files are never changed. If fewer than half the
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

Listening for whole words takes many times longer than matching known text, so this
does not go through the whole library. `server/jobs/audioText.js` does, in order:

1. books an admin asked for (**Make an ebook** on the book's page),
2. books without an ebook that someone listened to in the last 30 days.

An ebook that was written and later deleted is not made again unless asked for.

| File | What it does |
| --- | --- |
| `server/lib/audioTextAudio.js` | Cuts the audio into 15 to 30 second pieces at quiet spots |
| `server/lib/audioTextTool.js` | Runs the speech program on them |
| `server/lib/audioTextWrite.js` | Words to paragraphs (by pauses), chapters (the audiobook's own) and an EPUB |
| `server/lib/audioTextLibrary.js` | Saves `<Title> (from audio).epub` in the book's folder |

Saving adds one new file and never replaces one. It goes through AudiobookShelf's own
upload when that leads back to the same folder, and is written directly when it does
not and the server can see the library. A single loose audio file without a folder of
its own is refused. When Read with audio is added too, it is started right after.

About 1 word in 20 differs from the printed book. Names are the weak spot, there are
no quotation marks, and paragraphs are guesses. A page at the front says how the text
was made.

The program is [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), Apache-2.0. The
speech model is
[Parakeet TDT 0.6B v2](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2) by NVIDIA,
CC-BY 4.0, in sherpa-onnx's own packaging.
