### Security

- Workflow template interpolation, text and data transforms, JavaScript step inputs, and persisted run snapshots now enforce pre-allocation byte budgets (256 KiB per resolved field and step output, 512 KiB per step input set, and 4 MiB per run). Oversized samples and node tests return HTTP 400, and preview or live runs that exceed a budget fail the step cleanly without exhausting worker memory.
