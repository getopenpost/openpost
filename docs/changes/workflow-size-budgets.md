### Security

- Workflows have size limits: 288 KiB for a field or the output of a step, 576 KiB for everything a step reads and 4 MiB for a run. A step that would go over stops before it does anything and says why. When the answer to a finished action is too large, the run keeps a short record of it.
