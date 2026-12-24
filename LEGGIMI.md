# EasyMusic

App per esercitarsi con la musica, tutta nel telefono: player YouTube con loop A-B e velocità,
metronomo, accordatore, separazione delle tracce (voce, batteria, basso, chitarra, piano, altro)
e spartito/tab del basso. Non serve nessun server: questa cartella è un sito statico.

- `index.html`, `score.js`: l'interfaccia
- `local.js`: archivio delle separazioni nel telefono (IndexedDB) e collegamento ai worker
- `sep-worker.js`: separazione con Demucs (ONNX Runtime Web, WebGPU o WASM)
- `transcribe-worker.js`: note del basso (traduzione di `server/transcribe.py`)
- `sw.js`, `manifest.webmanifest`, `icons/`: app installabile e uso offline

Pubblicazione: GitHub Pages, cartella principale del ramo `main`.
