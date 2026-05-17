# Implementation Plan

## Phase 1: Core API
- Build fishnet-compatible endpoints:
  - POST /fishnet/acquire
  - POST /fishnet/analysis/{work_id}
  - POST /fishnet/move/{work_id}
  - POST /fishnet/abort/{work_id}
  - GET /fishnet/status
- Build app endpoints:
  - POST /api/jobs (submit PGN)
  - GET /api/jobs
  - GET /api/jobs/{id}

## Phase 2: PGN Processing
- Parse PGN into initial FEN + UCI move list.
- Generate analysis tasks with `skipPositions` policy.
- Persist tasks and responses.

## Phase 3: Web UI
- Submit PGN form
- Job list page
- Job detail + evaluation table/graph

## Phase 4: Hardening
- Optional API key mode for private use
- Retention/cleanup
- Observability and logs
