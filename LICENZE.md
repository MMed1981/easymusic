# Componenti di terze parti

- **Modello di separazione htdemucs_6s** (Demucs v4, Meta AI), versione ONNX per WebGPU
  [kramp/htdemucs-6s-webgpu-onnx](https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx) —
  licenza MIT. Non è in questa cartella: l'app lo scarica da Hugging Face al primo uso.
- **ONNX Runtime Web 1.31.1** (Microsoft) — licenza MIT. In `vendor/ort/` c'è il file di avvio;
  il motore WASM/WebGPU (29 MB) l'app lo scarica da jsDelivr alla stessa versione.
