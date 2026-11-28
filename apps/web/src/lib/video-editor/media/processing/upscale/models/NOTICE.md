# Anime4K CNN 2x (M) — bundled model weights

`anime4k_cnn_2x_m_rl.onnx` is the Anime4K `Upscale_CNN_x2_M` network with WebSR's live-action
weights. It is 12.7 KB, so it ships in the bundle rather than being downloaded at run time.

`convert-weights.py` regenerated it from WebSR's upstream JSON weights. It reproduces the
shader pipeline exactly, and its output is verified float32-exact against an independent NumPy
implementation of those shaders (`max|onnx - numpy| = 2.4e-07`).

The head's 56-channel skip connection is built as a **tree of 4-way concats** rather than one 14-way
concat. A WebGPU compute stage may bind at most `maxStorageBuffersPerShaderStage` buffers — the
default is 8 — and onnxruntime-web's `Concat` kernel binds one per input plus one for the output.
A 14-way concat needs 15, and the pipeline fails to compile as an _uncaptured_ validation error, so
onnxruntime never throws and never falls back to wasm; the model just emits garbage. Concatenation
along the channel axis is associative, so the tree is bit-identical. `convert-weights.py` asserts no
node exceeds the limit.

## Attribution

Both upstream projects are MIT licensed, as is FreeCut. Their copyright notices are retained here.

### bloc97/Anime4K — https://github.com/bloc97/Anime4K

The original network architecture.

> MIT License. Copyright (c) 2019 bloc97

### sb2702/websr — https://github.com/sb2702/websr

The WebGPU implementation, the JSON weight format this converter reads, and the retrained `rl`
weights.

> MIT License. Copyright (c) 2023 Sam Bhattacharyya
