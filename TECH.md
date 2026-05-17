# TECH

## Regression Test Protocol

Run from project root:

```bash
npm test
```

## Covered Points

1. Submit a PGN analysis job via app API
- Endpoint: `POST /api/jobs`
- Assertion: returns `201` with `id`, `workId`, `status=queued`

2. Acquire work via fishnet endpoint
- Endpoint: `POST /fishnet/acquire`
- Assertion: returns `202` and a work payload matching created `workId`

3. Submit analysis result from fishnet client
- Endpoint: `POST /fishnet/analysis/{work_id}`
- Assertion: returns `204`, and job transitions to `completed` with `result.type=analysis`

4. Submit move result from fishnet client
- Endpoint: `POST /fishnet/move/{work_id}`
- Assertion: returns `204`, and job transitions to `completed` with `result.type=move`

5. Abort work from fishnet client
- Endpoint: `POST /fishnet/abort/{work_id}`
- Assertion: returns `204`, and job transitions to `aborted` with `result.type=abort`

6. Retrieve completed result for review
- Endpoint: `GET /api/jobs/{id}`
- Assertion: job contains persisted `result` payload

7. Empty queue behavior
- Endpoint: `POST /fishnet/acquire`
- Assertion: returns `204` when no work is queued

8. Queue status reporting
- Endpoint: `GET /fishnet/status`
- Assertion: queued/acquired counters reflect state transitions

9. Web interface availability
- Endpoint: `GET /`
- Assertion: returns `200` and contains "Submit PGN"

10. Persistence across restart
- Scenario: create job, stop server, start server with same data file
- Assertion: previously created job is still available

## Manual Smoke Run

```bash
npm start
```

Then open `http://127.0.0.1:9665` and:
1. Submit PGN
2. Verify job appears in Jobs table
3. Run fishnet client against your private endpoint and verify result appears in Result pane

## Notes

- Default state file path: `apps/api/data/state.json`
- For isolated tests, a temporary state file is used per test run

11. Fishnet envelope validation
- Endpoints: `/fishnet/acquire`, `/fishnet/analysis/{id}`, `/fishnet/move/{id}`, `/fishnet/abort/{id}`
- Assertion: missing/invalid `fishnet.version` or `fishnet.apikey` returns `400`

12. Analysis payload validation
- Endpoint: `/fishnet/analysis/{id}`
- Assertion: missing `analysis` array returns `400`

13. UCI move passthrough in acquire
- Endpoint: `/fishnet/acquire`
- Assertion: if submitted PGN tokens are already UCI-formatted, response `moves` returns them space-separated

## SAN Conversion Status`r`n`r`n- SAN-to-UCI conversion is now implemented using `chess.js`.`r`n- `POST /api/jobs` parses SAN move sequences and stores UCI equivalents for fishnet acquire responses.`r`n- UCI token passthrough remains as fallback when input is already UCI-like.

14. SAN-to-UCI conversion
- Flow: POST /api/jobs with SAN PGN -> POST /fishnet/acquire`r
- Assertion: moves contains expected UCI sequence

15. Chunked analysis scheduling and aggregation
- Flow: submit long PGN with >12 plies, acquire all chunked work items, submit each chunk result
- Assertions:
  - `POST /api/jobs` returns `chunkCount > 1`
  - `POST /fishnet/acquire` returns one chunk work item per acquire until exhausted
  - job remains incomplete until all chunk work ids are submitted
  - final job transitions to `completed` with aggregated analysis result and `chunkCount`

## Chunking Behavior

- Chunk size is currently fixed at 12 positions (plies) per work item.
- `/fishnet/acquire` returns chunk-local tasks using:
  - `moves`: game move prefix required for that chunk
  - `skipPositions`: skips positions before chunk start
- `/fishnet/analysis/{work_id}` stores partial chunk results and merges when all chunks complete.

16. Chunk progress contract
- Endpoints: `GET /api/jobs`, `GET /api/jobs/{id}`
- Assertions:
  - responses include `completedChunks` and `totalChunks`
  - `completedChunks` increases as chunk analyses are submitted

17. Result viewer behavior
- UI endpoint: `GET /`
- Assertions:
  - jobs table shows chunk progress (`completed/total`)
  - selected job renders per-ply analysis rows (depth, score, pv)
  - raw JSON remains available for debugging

18. Jobs list pagination/filtering/sorting
- Endpoint: `GET /api/jobs`
- Query params:
  - `status` (optional): `queued|acquired|completed|aborted`
  - `page` (optional, default `1`)
  - `pageSize` (optional, default `50`, max `200`)
  - `sort` (optional): `asc|desc` by `createdAt` (default `desc`)
- Assertions:
  - response includes `page`, `pageSize`, `total`, and paged `jobs[]`
  - filtering by `status` returns only matching jobs
  - `sort=asc` returns jobs oldest-first by `createdAt`

19. Review payload generation
- Endpoint: `GET /api/jobs/{id}` after analysis completion
- Assertions:
  - `result.review.positions[]` exists with FEN timeline for board replay
  - `result.review.mistakes[]` exists with severity classification

20. Board-review UI behavior
- UI endpoint: `GET /`
- Assertions:
  - board view renders from selected job review FEN
  - `Prev Move` / `Next Move` navigates ply timeline
  - mistake list items jump board to relevant ply

21. PGN viewer readability and layout
- UI endpoint: `GET /`
- Assertions:
  - board uses light/brown readable palette (not dark/low-contrast texture)
  - moves panel text is legible with clear current-move highlight
  - viewer expands to card width without creating page-level horizontal overflow
