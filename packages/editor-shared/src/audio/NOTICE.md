# Silero VAD 6.3

`silero_vad.onnx` is the [unmodified 16 kHz ONNX model](https://github.com/snakers4/silero-vad/blob/63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01/src/silero_vad/data/silero_vad_16k_op15.onnx)
from [Silero VAD v6.3](https://github.com/snakers4/silero-vad/releases/tag/v6.3).
The analysis worker resamples every channel to 16 kHz before inference, so it only needs this smaller export.

SHA-256 `59892301a48e373121ff29ef512598b4e5ff7ebba1a461e05d490fb3c21b354b`

The web app ships the [MIT model license and ISC adapter license](../../../../apps/web/static/licenses/silero-vad/LICENSE).
