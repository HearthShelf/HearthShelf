# Read+Listen

The sentence being narrated lights up in the ebook reader, and pages turn on
their own. Works for a book that has both an EPUB and audio.

## Adding it

Config > Read+Listen > **Add**. There is nothing to configure. The server:

1. makes sure it has lasting access to the library (if it has none, it creates an
   AudiobookShelf API key named `hearthshelf-service:...` for the admin who clicked),
2. downloads about 250 MB of pinned, checksum-verified files into
   `QG_DATA_DIR/readalong-tool`,
3. works through the library one book at a time at the lowest CPU priority,
   starting with books someone is in the middle of,
4. looks for new or changed books every hour (the `read-along` job).

**Remove** stops the work and deletes the download. Finished books keep working.

## How a book is done

`server/jobs/readAlongSync.js` runs three steps, then deletes its working files:

| Step | What happens |
| --- | --- |
| Preparing | Copies the EPUB and tags every sentence in the copy |
| Listening | A speech model turns the audio into letter probabilities |
| Matching | Lines those up with the sentences |

`server/lib/readAlongConvert.js` turns the result into character ranges of the
original ebook, saved by `server/lib/readAlongStore.js`. Library files are never
changed. If fewer than half the sentences are heard, the book is reported as "not
the same text" instead of being highlighted wrongly.

Audio is read straight from disk when the server can see the same path as
AudiobookShelf (the all-in-one image). Otherwise it is copied from AudiobookShelf
first, which needs free space for one book at a time.

Only English for now. Another language needs its own entry in `MODELS` in
`server/lib/readAlongTool.js`; the book's language picks the model.

## The program it downloads

The aligner is `estie` from the
[Storyteller project](https://gitlab.com/storyteller-platform/storyteller),
GPL-3.0. HearthShelf runs it as a separate program and does not ship it: each
server downloads it from that project.

It needs glibc, which Alpine lacks, so the image carries a small copy in
`/usr/local/lib/hearthshelf/glibc` that is used only to start this program.

## The speech model

[Citrinet 256](https://huggingface.co/nvidia/stt_en_citrinet_256_ls) by NVIDIA,
[CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/). It runs on the CPU; no
NVIDIA hardware is involved. `scripts/readalong-model/convert.py` changes it into
the letter-based form the aligner needs, and always produces the same bytes, so
the pinned checksum can be checked by anyone. We host the result; the licence asks
for credit and a note that it was changed, shown on the Read+Listen admin page and
stored inside the file.

The aligner thinks it is running its own `quartznet15x5` model, because that is
the only letter-based kind it knows. If our file is missing it quietly downloads
the original, so `installTool` always writes the files that stop it.
