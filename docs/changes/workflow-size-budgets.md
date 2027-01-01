### Security

- Workflow template interpolation, text and data transforms, JavaScript steps, and persisted run snapshots now enforce pre-allocation content-byte budgets (288 KiB per resolved field and step output, 576 KiB per step input set, 4 MiB per run, and 10,000 JSON nesting levels). Oversized samples and node tests return HTTP 400, pure steps that exceed a budget fail cleanly without exhausting worker memory, and side-effecting steps check run headroom before acting or keep a compact identifying output if an oversized reply arrives after the action completes.
