"""Batch text-to-speech with Piper. stdin: JSON list of {text, out, ls}. Writes 22 kHz mono WAVs."""
import json, sys, wave
from piper import PiperVoice
from piper.config import SynthesisConfig

voice = PiperVoice.load(sys.argv[1])
jobs = json.load(sys.stdin)
for i, j in enumerate(jobs):
    with wave.open(j['out'], 'wb') as w:
        voice.synthesize_wav(j['text'], w, syn_config=SynthesisConfig(length_scale=j.get('ls', 1.0)))
    if i % 50 == 0:
        print(f'{i}/{len(jobs)}', file=sys.stderr, flush=True)
