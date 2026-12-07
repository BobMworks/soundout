# SoundOut: a phonics course that listens

A reading course for young children that runs in the browser on a phone, tablet or computer.
Your child reads each word or sentence aloud. A speech model **running on the device** checks
the reading sound by sound and shows which letters were right (green), nearly right (yellow)
or need another try (red). No recordings are stored or sent anywhere.

* **9 units, 47 lessons, about 400 words and 30 sentences**, in a standard American
  phonics order: letter sounds → sound pairs (sh, ch, th, ck, ng) → blends → magic e →
  vowel teams → bossy r → other vowels (ou, oi, aw) → tricky words → sentences.
* **Four kinds of activity:** learn a sound (tap a letter to hear it, then say its picture
  word), read a word, a "which word did you hear?" game, and reading sentences.
* **A profile for each child**, with separate progress, stars, a practice mode for weaker
  words, and a strictness setting (gentle for 4 to 6 year olds).
* **A grown-ups area** behind a sum question: progress reports (which sounds and words
  need practice), settings, "start from unit" for older readers, a microphone test, and
  recording letter sounds in your own voice.
* **Works offline** after the first visit, and can be installed on the home screen.

## Putting it on your phone

Phones only allow the microphone on secure (`https://`) pages, so the `app/` folder
needs to be hosted on a free static site. Any of these work:

**GitHub Pages**
1. Create a new repository on GitHub and upload the *contents* of `app/`
   (index.html at the top level).
2. Go to Settings → Pages → Deploy from branch → `main` / root.
3. After a minute, open `https://<your-name>.github.io/<repo>/` on the phone.

**Netlify or Cloudflare Pages:** drag the `app` folder into the dashboard's
"deploy manually" box.

Then on the phone:
* **iPhone (Safari):** Share → **Add to Home Screen**.
* **Android (Chrome):** ⋮ menu → **Install app** / **Add to Home screen**.

On first launch it asks you to add your readers and to download the **listening helper**,
about 120 MB, once. Use Wi-Fi. After that everything works offline.

### Where the speech model comes from
* If `app/model/phoneme.onnx.part0..2` are hosted with the app, those are used.
* Otherwise the app downloads the same file from Hugging Face
  (`ozanmrcan/hubert-base-phoneme-en-onnx-int8`, pinned to one exact revision) the first
  time. This means the 18 MB `app/` folder works on its own.
* To host the model yourself, put the three parts in `app/model/`
  (`split -b 41000000 -d -a 1 phoneme.onnx phoneme.onnx.part`).
  Each part is under GitHub's 100 MB file limit.

### Trying it on a computer
```
cd app && python3 -m http.server 8000
```
Then open http://localhost:8000 in Chrome, Edge or Safari. Browsers allow the microphone
on `localhost` without https.

## How the listening works

1. The microphone records until the child stops talking (automatic voice detection).
2. A HuBERT phoneme model (95M parameters, int8, Apache-2.0) runs in a background worker
   through ONNX Runtime Web (WebAssembly). It outputs, every 20 ms, how likely each of
   the 39 American English sounds is.
3. For each sound in the target word, the scorer (`app/js/scorer.js`) asks: *does the
   correct sound explain the recording better than any other sound in its place, or
   than leaving it out?* It also checks for extra sounds ("sat" read for "at").
   The result decides the colour of each letter tile and which sound to replay as a hint.
4. It is deliberately forgiving about natural variation: cot/caught vowels, "pig"
   sounding like "pik" at the end of a word, and reduced vowels in sentences. The sound
   a lesson is teaching (for example "sh" in the sh lesson) is checked more strictly.

**Measured on the course's own recordings** (`npm run qa`):

| Setting | Correct readings accepted | Wrong word passed |
|---|---|---|
| Gentle | ~91% | ~1% |
| Normal | ~90% | ~0.7% |

Those numbers come from a synthetic adult voice, not from children. Expect some
"try again" results on correct readings, especially:

* **Young children's voices.** The model was trained on adult speech. Gentle mode and
  the always-move-on-after-a-few-tries design are there for this.
* **sh vs ch, and th vs f/t:** the hardest pairs for the model.
* **Noisy rooms:** read somewhere quiet, holding the phone about a foot away.

Each child's report in the grown-ups area shows which sounds keep being marked wrong.
If one looks unfair, switch that child to **Gentle**.

## Rebuilding (only if you change the course)

You need Node 18+, ffmpeg and Python with `piper-tts` plus the
[Amy voice](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/amy/medium).

```
npm install
npm run course                                   # tools/course-src.mjs -> app/js/course.js (checks every word)
PIPER_PY=/path/to/python VOICE=/path/en_US-amy-medium.onnx npm run audio   # makes app/audio/*
npm run qa                                       # listening accuracy on the course
npm run sw                                       # refresh the offline file list (run after any change)
```

Words are written with letter groups, e.g. `sh.i.p|🚢` or `c.a.k.e~|🎂`
(`~` = silent letter, `:2` = a group making two sounds, `*` = tricky word).
Pronunciations come from the CMU Pronouncing Dictionary, and the build stops if a word's
letter groups don't line up with its sounds.

## Credits and licences
* Speech model: HuBERT (Meta), fine-tuned by Peacockery, int8 export by ozanmrcan (Apache-2.0).
* Runtime: ONNX Runtime Web (MIT). Pronunciations: CMU Pronouncing Dictionary (BSD).
* Voice: Piper "Amy" (see its model card). Font: Andika by SIL (OFL), chosen for its
  child-friendly "a" and "g".
