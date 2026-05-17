import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";

async function withServer(fn) {
  const dataFile = path.join(os.tmpdir(), `fishnet-private-${randomUUID()}.json`);
  const app = createApp({ dataFile });
  app.reset();
  const server = http.createServer(app.handler);
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    await fn({ base, dataFile });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (fs.existsSync(dataFile)) fs.unlinkSync(dataFile);
  }
}

test("submit job -> acquire -> submit analysis -> read job", async () => {
  await withServer(async ({ base }) => {
    const pgn = `[Event "Test"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6`;

    const createRes = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();

    const acquireRes = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    assert.equal(acquireRes.status, 202);
    const acquired = await acquireRes.json();
    assert.equal(acquired.work.id, created.workId);

    const submitRes = await fetch(`${base}/fishnet/analysis/${created.workId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fishnet: { version: "x", apikey: "" },
        stockfish: { flavor: "nnue" },
        analysis: [{ depth: 12, score: { cp: 34 }, pv: "e2e4 e7e5" }],
      }),
    });
    assert.equal(submitRes.status, 204);

    const jobRes = await fetch(`${base}/api/jobs/${created.id}`);
    const job = await jobRes.json();
    assert.equal(job.status, "completed");
    assert.equal(job.result.type, "analysis");
  });
});

test("fishnet move endpoint completes job", async () => {
  await withServer(async ({ base }) => {
    const createRes = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn: "1. e4 e5" }),
    });
    const created = await createRes.json();

    await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });

    const moveRes = await fetch(`${base}/fishnet/move/${created.workId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" }, move: { bestmove: "e2e4" } }),
    });
    assert.equal(moveRes.status, 204);

    const jobRes = await fetch(`${base}/api/jobs/${created.id}`);
    const job = await jobRes.json();
    assert.equal(job.status, "completed");
    assert.equal(job.result.type, "move");
    assert.equal(job.result.move.bestmove, "e2e4");
  });
});

test("fishnet abort endpoint marks job aborted", async () => {
  await withServer(async ({ base }) => {
    const createRes = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn: "1. d4 d5" }),
    });
    const created = await createRes.json();

    const abortRes = await fetch(`${base}/fishnet/abort/${created.workId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    assert.equal(abortRes.status, 204);

    const jobRes = await fetch(`${base}/api/jobs/${created.id}`);
    const job = await jobRes.json();
    assert.equal(job.status, "aborted");
    assert.equal(job.result.type, "abort");

    const acquireRes = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    assert.equal(acquireRes.status, 204);
  });
});

test("state persists across app restart", async () => {
  const dataFile = path.join(os.tmpdir(), `fishnet-private-${randomUUID()}.json`);

  const app1 = createApp({ dataFile });
  app1.reset();
  const s1 = http.createServer(app1.handler);
  await new Promise((resolve) => s1.listen(0, resolve));
  const base1 = `http://127.0.0.1:${s1.address().port}`;

  const createRes = await fetch(`${base1}/api/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pgn: "1. c4 e5" }),
  });
  const created = await createRes.json();
  await new Promise((resolve) => s1.close(resolve));

  const app2 = createApp({ dataFile });
  const s2 = http.createServer(app2.handler);
  await new Promise((resolve) => s2.listen(0, resolve));
  const base2 = `http://127.0.0.1:${s2.address().port}`;

  const jobRes = await fetch(`${base2}/api/jobs/${created.id}`);
  assert.equal(jobRes.status, 200);
  const job = await jobRes.json();
  assert.equal(job.status, "queued");

  await new Promise((resolve) => s2.close(resolve));
  if (fs.existsSync(dataFile)) fs.unlinkSync(dataFile);
});

test("acquire returns 204 when queue empty", async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    assert.equal(res.status, 204);
  });
});

test("status reflects queued and acquired counts", async () => {
  await withServer(async ({ base }) => {
    await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn: "1. d4 d5" }),
    });

    let statusRes = await fetch(`${base}/fishnet/status`);
    let status = await statusRes.json();
    assert.equal(status.analysis.user.queued, 1);
    assert.equal(status.analysis.user.acquired, 0);

    await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });

    statusRes = await fetch(`${base}/fishnet/status`);
    status = await statusRes.json();
    assert.equal(status.analysis.user.queued, 0);
    assert.equal(status.analysis.user.acquired, 1);
  });
});

test("web root serves UI", async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Submit PGN/i);
  });
});

test("acquire rejects missing fishnet envelope", async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 400);
  });
});

test("analysis rejects invalid payload", async () => {
  await withServer(async ({ base }) => {
    const createRes = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn: "1. e4 e5" }),
    });
    const created = await createRes.json();

    const res = await fetch(`${base}/fishnet/analysis/${created.workId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    assert.equal(res.status, 400);
  });
});

test("acquire returns UCI moves when PGN tokens are UCI", async () => {
  await withServer(async ({ base }) => {
    await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn: "1. e2e4 e7e5 2. g1f3 b8c6" }),
    });

    const acquireRes = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });

    assert.equal(acquireRes.status, 202);
    const payload = await acquireRes.json();
    assert.equal(payload.moves, "e2e4 e7e5 g1f3 b8c6");
  });
});

test("acquire converts SAN PGN moves to UCI", async () => {
  await withServer(async ({ base }) => {
    await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn: "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6" }),
    });

    const acquireRes = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });

    assert.equal(acquireRes.status, 202);
    const payload = await acquireRes.json();
    assert.equal(payload.moves, "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6");
  });
});

test("long game is chunked and completes after all chunk submissions", async () => {
  await withServer(async ({ base }) => {
    const pgn = "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7";

    const createRes = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn }),
    });
    const created = await createRes.json();
    assert.ok(created.chunkCount > 1);

    const acquiredIds = [];
    for (let i = 0; i < created.chunkCount; i++) {
      const acquireRes = await fetch(`${base}/fishnet/acquire`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
      });
      assert.equal(acquireRes.status, 202);
      const task = await acquireRes.json();
      acquiredIds.push(task.work.id);

      const submitRes = await fetch(`${base}/fishnet/analysis/${task.work.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fishnet: { version: "x", apikey: "" }, analysis: [{ depth: 10, score: { cp: 12 }, pv: "e2e4" }] }),
      });
      assert.equal(submitRes.status, 204);
    }

    const emptyAcquire = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    assert.equal(emptyAcquire.status, 204);

    const jobRes = await fetch(`${base}/api/jobs/${created.id}`);
    const job = await jobRes.json();
    assert.equal(job.status, "completed");
    assert.equal(job.result.type, "analysis");
    assert.equal(job.result.chunkCount, created.chunkCount);
    assert.equal(Object.keys(job.partialResults).length, created.chunkCount);
  });
});

test("job endpoints expose chunk progress fields", async () => {
  await withServer(async ({ base }) => {
    const pgn = "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6";
    const createRes = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn }),
    });
    const created = await createRes.json();

    const listRes = await fetch(`${base}/api/jobs`);
    const list = await listRes.json();
    const listed = list.jobs.find((j) => j.id === created.id);
    assert.ok(listed);
    assert.equal(listed.completedChunks, 0);
    assert.equal(listed.totalChunks, created.chunkCount);

    const acquireRes = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    const task = await acquireRes.json();
    await fetch(`${base}/fishnet/analysis/${task.work.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" }, analysis: [{ depth: 8, score: { cp: 10 }, pv: "e2e4" }] }),
    });

    const detailRes = await fetch(`${base}/api/jobs/${created.id}`);
    const detail = await detailRes.json();
    assert.equal(detail.completedChunks, 1);
    assert.equal(detail.totalChunks, created.chunkCount);
  });
});

test("jobs endpoint supports pagination, filtering, and sorting", async () => {
  await withServer(async ({ base }) => {
    const mk = async (pgn) =>
      fetch(`${base}/api/jobs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pgn }),
      });

    await mk("1. e4 e5");
    await mk("1. d4 d5");
    await mk("1. c4 e5");

    // Move one job to acquired.
    await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });

    const pagedRes = await fetch(`${base}/api/jobs?page=1&pageSize=2&sort=desc`);
    const paged = await pagedRes.json();
    assert.equal(paged.page, 1);
    assert.equal(paged.pageSize, 2);
    assert.equal(paged.total, 3);
    assert.equal(paged.jobs.length, 2);

    const queuedRes = await fetch(`${base}/api/jobs?status=queued&page=1&pageSize=10`);
    const queued = await queuedRes.json();
    assert.equal(queued.jobs.every((j) => j.status === "queued"), true);
    assert.equal(queued.total, 2);

    const ascRes = await fetch(`${base}/api/jobs?page=1&pageSize=10&sort=asc`);
    const asc = await ascRes.json();
    assert.equal(asc.jobs.length, 3);
    const created = asc.jobs.map((j) => j.createdAt);
    const sorted = [...created].sort((a, b) => String(a).localeCompare(String(b)));
    assert.deepEqual(created, sorted);
  });
});

test("jobs endpoint exposes player names from PGN headers", async () => {
  await withServer(async ({ base }) => {
    const createRes = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn: '[White "Ada"]\n[Black "Grace"]\n[Date "2026.05.14"]\n\n1. e4 e5' }),
    });
    const created = await createRes.json();

    const listRes = await fetch(`${base}/api/jobs`);
    const list = await listRes.json();
    const listed = list.jobs.find((j) => j.id === created.id);
    assert.deepEqual(listed.players, { white: "Ada", black: "Grace" });
    assert.equal(listed.playedDate, "2026.05.14");

    const detailRes = await fetch(`${base}/api/jobs/${created.id}`);
    const detail = await detailRes.json();
    assert.deepEqual(detail.players, { white: "Ada", black: "Grace" });
    assert.equal(detail.playedDate, "2026.05.14");
  });
});

test("jobs endpoint can sort by played date", async () => {
  await withServer(async ({ base }) => {
    const mk = (date, white) =>
      fetch(`${base}/api/jobs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pgn: `[White "${white}"]\n[Black "Opponent"]\n[Date "${date}"]\n\n1. e4 e5` }),
      });

    await mk("2026.05.15", "Middle");
    await mk("2026.05.17", "Newest");
    await mk("2026.05.14", "Oldest");

    const res = await fetch(`${base}/api/jobs?page=1&pageSize=2&sort=desc&sortBy=playedDate`);
    const data = await res.json();

    assert.equal(data.pageSize, 2);
    assert.equal(data.jobs.length, 2);
    assert.deepEqual(data.jobs.map((job) => job.playedDate), ["2026.05.17", "2026.05.15"]);
    assert.deepEqual(data.jobs.map((job) => job.players.white), ["Newest", "Middle"]);
  });
});

test("delete job removes game review and queued fishnet work", async () => {
  await withServer(async ({ base }) => {
    const createRes = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn: "1. e4 e5" }),
    });
    const created = await createRes.json();

    const deleteRes = await fetch(`${base}/api/jobs/${created.id}`, { method: "DELETE" });
    assert.equal(deleteRes.status, 204);

    const detailRes = await fetch(`${base}/api/jobs/${created.id}`);
    assert.equal(detailRes.status, 404);

    const listRes = await fetch(`${base}/api/jobs`);
    const list = await listRes.json();
    assert.equal(list.total, 0);

    const acquireRes = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    assert.equal(acquireRes.status, 204);
  });
});

test("analysis result includes review positions and mistake detection", async () => {
  await withServer(async ({ base }) => {
    const createRes = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn: "1. e4 e5" }),
    });
    const created = await createRes.json();

    const acquireRes = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    const acquired = await acquireRes.json();

    const submitRes = await fetch(`${base}/fishnet/analysis/${acquired.work.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fishnet: { version: "x", apikey: "" },
        analysis: [
          { depth: 12, score: { cp: 120 }, pv: "e2e4" },
          { depth: 12, score: { cp: -20 }, pv: "e7e5" },
          { depth: 12, score: { cp: -220 }, pv: "g1f3" }
        ],
      }),
    });
    assert.equal(submitRes.status, 204);

    const jobRes = await fetch(`${base}/api/jobs/${created.id}`);
    const job = await jobRes.json();
    assert.equal(job.status, "completed");
    assert.ok(job.result.review);
    assert.ok(Array.isArray(job.result.review.positions));
    assert.ok(job.result.review.positions.length >= 1);
    assert.ok(Array.isArray(job.result.review.mistakes));
    assert.ok(Array.isArray(job.result.review.moveReviews));
    assert.ok(job.result.review.overview);
    assert.equal(typeof job.result.review.overview.accuracy.white, "number");
    assert.equal(typeof job.result.review.overview.counts.white.blunder, "number");
  });
});

test("alternative review queues targeted fishnet work and compares improvement", async () => {
  await withServer(async ({ base }) => {
    const createRes = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn: "1. e4 e5" }),
    });
    const created = await createRes.json();

    const acquireRes = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    const acquired = await acquireRes.json();

    const submitRes = await fetch(`${base}/fishnet/analysis/${acquired.work.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fishnet: { version: "x", apikey: "" },
        analysis: [
          { depth: 12, score: { cp: 120 }, pv: "e2e4" },
          { depth: 12, score: { cp: -20 }, pv: "e7e5" },
          { depth: 12, score: { cp: -220 }, pv: "g1f3" },
        ],
      }),
    });
    assert.equal(submitRes.status, 204);

    const altRes = await fetch(`${base}/api/jobs/${created.id}/alternatives`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mistakePly: 1, move: "d4" }),
    });
    assert.equal(altRes.status, 201);
    const alt = await altRes.json();
    assert.equal(alt.alternativeUci, "d2d4");
    assert.equal(alt.status, "queued");

    const altAcquireRes = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    assert.equal(altAcquireRes.status, 202);
    const altTask = await altAcquireRes.json();
    assert.equal(altTask.work.id, alt.workId);
    assert.equal(altTask.position, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    assert.equal(altTask.moves, "d2d4");

    const altSubmitRes = await fetch(`${base}/fishnet/analysis/${alt.workId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fishnet: { version: "x", apikey: "" },
        analysis: [
          { depth: 12, score: { cp: 120 }, pv: "d2d4" },
          { depth: 12, score: { cp: -80 }, pv: "d7d5" },
        ],
      }),
    });
    assert.equal(altSubmitRes.status, 204);

    const jobRes = await fetch(`${base}/api/jobs/${created.id}`);
    const job = await jobRes.json();
    const savedAlt = job.alternativeReviews[alt.id];
    assert.equal(savedAlt.status, "completed");
    assert.equal(savedAlt.result.verdict, "better");
    assert.equal(savedAlt.result.improvementCp, 60);
  });
});

test("alternative review rejects illegal moves", async () => {
  await withServer(async ({ base }) => {
    const createRes = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pgn: "1. e4 e5" }),
    });
    const created = await createRes.json();

    const acquireRes = await fetch(`${base}/fishnet/acquire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fishnet: { version: "x", apikey: "" } }),
    });
    const acquired = await acquireRes.json();

    await fetch(`${base}/fishnet/analysis/${acquired.work.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fishnet: { version: "x", apikey: "" },
        analysis: [
          { depth: 12, score: { cp: 120 }, pv: "e2e4" },
          { depth: 12, score: { cp: -20 }, pv: "e7e5" },
          { depth: 12, score: { cp: -220 }, pv: "g1f3" },
        ],
      }),
    });

    const altRes = await fetch(`${base}/api/jobs/${created.id}/alternatives`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mistakePly: 1, move: "Ke2" }),
    });
    assert.equal(altRes.status, 400);
  });
});
