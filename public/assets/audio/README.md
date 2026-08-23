# Nova Strike Audio

Generated on 2026-08-23 through the remote ACE-Step audio service.

- Music: ACE-Step 1.5 XL SFT, HQ mode, OGG, A minor.
- Menu: 78 BPM, 48 seconds, seed 4100.
- Waves 1-10: 108-150 BPM, 48 seconds each, seeds 4101-4110.
- Game over: 72 BPM, 36 seconds, seed 4111.
- SFX: Stable Audio 3 Medium, OGG, seeds 5100-5116.

The generated soundtrack follows a dark synthwave palette with increasing
tempo and orchestration across the wave arc. Runtime paths and mix values live
in `src/tuning.js`. `src/audio.js` keeps only the active and next music buffers
decoded, crossfades tracks, and retains the original Web Audio synth catalogue
as a loading/failure fallback.
