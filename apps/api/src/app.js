import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Chess } from "chess.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webRoot = path.resolve(__dirname, "../../web/public");
const vendorRoot = path.resolve(__dirname, "../../web/public/vendor");
const defaultDataFile = path.resolve(__dirname, "../data/state.json");
const CHUNK_PLY = 12;
const WORK_TIMEOUT_MS = 20000;

function newWorkId() {
  // fishnet client decodes work id into ArrayString<24>, so keep <= 24 chars.
  return randomBytes(12).toString("hex");
}

function createState() {
  return {
    jobs: new Map(),
    workQueue: [],
    workById: new Map(),
    workMetaById: new Map(),
    completedByWorkId: new Map(),
  };
}

function parsePgnMoves(pgn) {
  const noTags = pgn
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\{[^}]*\}/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\d+\.(\.\.)?/g, " ")
    .replace(/1-0|0-1|1\/2-1\/2|\*/g, " ")
    .trim();
  if (!noTags) return [];
  return noTags.split(/\s+/).filter(Boolean);
}

function parsePgnHeaders(pgn) {
  const headers = {};
  const tagPattern = /^\s*\[([A-Za-z0-9_]+)\s+"([^"]*)"\]\s*$/gm;
  let match;
  while ((match = tagPattern.exec(pgn))) headers[match[1]] = match[2];
  return headers;
}

function playersFromPgn(pgn) {
  const headers = parsePgnHeaders(typeof pgn === "string" ? pgn : "");
  return {
    white: headers.White || "White",
    black: headers.Black || "Black",
  };
}

function playedDateFromPgn(pgn) {
  const headers = parsePgnHeaders(typeof pgn === "string" ? pgn : "");
  return headers.Date || "";
}

function toUciMoves(tokens) {
  const chess = new Chess();
  const sanUci = [];
  let sanOk = true;
  for (const token of tokens) {
    try {
      const move = chess.move(token, { sloppy: true });
      if (!move) {
        sanOk = false;
        break;
      }
      sanUci.push(`${move.from}${move.to}${move.promotion ?? ""}`);
    } catch {
      sanOk = false;
      break;
    }
  }
  if (sanOk && sanUci.length === tokens.length) return sanUci;
  return tokens.filter((t) => /^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(t));
}

function buildChunks(uciMoves) {
  const positions = uciMoves.length + 1;
  if (positions <= 0) return [];
  const chunks = [];
  for (let start = 0; start < positions; start += CHUNK_PLY) {
    const end = Math.min(start + CHUNK_PLY - 1, positions - 1);
    chunks.push({ start, end });
  }
  return chunks;
}

function validateFishnetEnvelope(body) {
  if (!body || typeof body !== "object") return "request body must be a JSON object";
  if (!body.fishnet || typeof body.fishnet !== "object") return "fishnet object is required";
  if (typeof body.fishnet.version !== "string" || !body.fishnet.version.trim()) return "fishnet.version is required";
  if (typeof body.fishnet.apikey !== "string") return "fishnet.apikey must be a string";
  return null;
}

export function createApp(options = {}) {
  const dataFile = options.dataFile ?? defaultDataFile;
  const state = createState();
  loadState(state, dataFile);

  async function handler(req, res) {
    const url = new URL(req.url, "http://localhost");

    if (req.method === "GET" && url.pathname === "/") return serveFile(res, path.join(webRoot, "index.html"), "text/html; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/app.js") return serveFile(res, path.join(webRoot, "app.js"), "text/javascript; charset=utf-8");
    if (req.method === "GET" && url.pathname.startsWith("/vendor/")) {
      const rel = url.pathname.slice("/vendor/".length);
      const safePath = path.normalize(rel).replace(/^(\.\.[\/\\])+/, "");
      const fullPath = path.join(vendorRoot, safePath);
      if (!fullPath.startsWith(vendorRoot)) return json(res, 403, { error: "forbidden" });
      const type = fullPath.endsWith(".css")
        ? "text/css; charset=utf-8"
        : fullPath.endsWith(".js")
          ? "text/javascript; charset=utf-8"
          : "application/octet-stream";
      return serveFile(res, fullPath, type);
    }
    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true });

    if (req.method === "POST" && url.pathname === "/api/jobs") {
      const body = await readJson(req, res);
      if (!body) return;
      if (typeof body.pgn !== "string" || !body.pgn.trim()) return json(res, 400, { error: "pgn is required" });

      const jobId = randomUUID();
      const headers = parsePgnHeaders(body.pgn);
      const sanMoves = parsePgnMoves(body.pgn);
      const uciMoves = toUciMoves(sanMoves);
      const chunks = buildChunks(uciMoves);
      const workIds = chunks.map(() => newWorkId());

      const job = {
        id: jobId,
        status: "queued",
        createdAt: new Date().toISOString(),
        pgn: body.pgn,
        players: {
          white: headers.White || "White",
          black: headers.Black || "Black",
        },
        playedDate: headers.Date || "",
        sanMoves,
        uciMoves,
        workId: workIds[0],
        workIds,
        partialResults: {},
        result: null,
      };

      state.jobs.set(jobId, job);
      for (let i = 0; i < workIds.length; i++) {
        const workId = workIds[i];
        state.workById.set(workId, jobId);
        state.workMetaById.set(workId, chunks[i]);
        state.workQueue.push(workId);
      }
      saveState(state, dataFile);

      return json(res, 201, {
        id: jobId,
        workId: workIds[0],
        workIds,
        status: job.status,
        chunkCount: chunks.length,
        completedChunks: 0,
        totalChunks: chunks.length,
      });
    }

    if (req.method === "GET" && url.pathname === "/api/jobs") {
      const statusFilter = url.searchParams.get("status");
      const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
      const pageSize = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get("pageSize") ?? "50", 10) || 50));
      const sort = (url.searchParams.get("sort") ?? "desc").toLowerCase() === "asc" ? "asc" : "desc";
      const sortBy = url.searchParams.get("sortBy") === "playedDate" ? "playedDate" : "createdAt";

      let items = [...state.jobs.values()];
      if (statusFilter) {
        items = items.filter((j) => j.status === statusFilter);
      }
      items.forEach(hydrateJob);
      items.sort((a, b) => compareJobsForList(a, b, sortBy, sort));
      const total = items.length;
      const start = (page - 1) * pageSize;
      const end = start + pageSize;
      const paged = items.slice(start, end);

      return json(res, 200, {
        jobs: paged.map((j) => {
          hydrateJob(j);
          const progress = getChunkProgress(j);
          return {
            id: j.id,
            status: j.status,
            createdAt: j.createdAt,
            workId: j.workId,
            players: j.players ?? playersFromPgn(j.pgn),
            playedDate: j.playedDate ?? playedDateFromPgn(j.pgn),
            completedChunks: progress.completedChunks,
            totalChunks: progress.totalChunks,
          };
        }),
        page,
        pageSize,
        total,
      });
    }

    if (req.method === "GET" && url.pathname.startsWith("/api/jobs/")) {
      const id = url.pathname.slice("/api/jobs/".length);
      const job = state.jobs.get(id);
      if (!job) return json(res, 404, { error: "job not found" });
      hydrateJob(job);
      return json(res, 200, { ...job, players: job.players ?? playersFromPgn(job.pgn), playedDate: job.playedDate ?? playedDateFromPgn(job.pgn), ...getChunkProgress(job) });
    }

    if (req.method === "DELETE" && url.pathname.startsWith("/api/jobs/")) {
      const id = url.pathname.slice("/api/jobs/".length);
      const job = state.jobs.get(id);
      if (!job) return json(res, 404, { error: "job not found" });

      const workIds = new Set(job.workIds ?? []);
      if (job.workId) workIds.add(job.workId);
      for (const alternative of Object.values(job.alternativeReviews ?? {})) {
        if (alternative.workId) workIds.add(alternative.workId);
      }

      state.workQueue = state.workQueue.filter((workId) => !workIds.has(workId));
      for (const workId of workIds) {
        state.workById.delete(workId);
        state.workMetaById.delete(workId);
        state.completedByWorkId.delete(workId);
      }
      state.jobs.delete(id);
      saveState(state, dataFile);
      res.statusCode = 204;
      return res.end();
    }

    if (req.method === "POST" && url.pathname.match(/^\/api\/jobs\/[^/]+\/alternatives$/)) {
      const id = url.pathname.split("/")[3];
      const job = state.jobs.get(id);
      if (!job) return json(res, 404, { error: "job not found" });
      if (!job.result?.review) return json(res, 409, { error: "job does not have a completed review" });

      const body = await readJson(req, res);
      if (!body) return;

      const mistakePly = Number.parseInt(String(body.mistakePly ?? ""), 10);
      if (!Number.isInteger(mistakePly) || mistakePly < 1) return json(res, 400, { error: "mistakePly must be a positive integer" });
      if (typeof body.move !== "string" || !body.move.trim()) return json(res, 400, { error: "move is required" });

      const mistake = job.result.review.mistakes.find((m) => m.ply === mistakePly);
      if (!mistake) return json(res, 404, { error: "mistake not found for this job" });

      const basePosition = job.result.review.positions.find((p) => p.ply === mistakePly - 1);
      if (!basePosition?.fen) return json(res, 409, { error: "base position is not available for this mistake" });

      const alternative = parseMoveFromFen(basePosition.fen, body.move);
      if (!alternative) return json(res, 400, { error: "move is not legal from the selected mistake position" });

      const altId = randomUUID();
      const workId = newWorkId();
      const altReview = {
        id: altId,
        sourceJobId: job.id,
        mistakePly,
        baseFen: basePosition.fen,
        originalMove: mistake.move,
        alternativeMove: body.move.trim(),
        alternativeUci: alternative.uci,
        alternativeSan: alternative.san,
        status: "queued",
        workId,
        createdAt: new Date().toISOString(),
        result: null,
      };

      job.alternativeReviews ??= {};
      job.alternativeReviews[altId] = altReview;
      state.workById.set(workId, job.id);
      state.workMetaById.set(workId, { type: "alternative", alternativeId: altId });
      state.workQueue.push(workId);
      saveState(state, dataFile);

      return json(res, 201, altReview);
    }

    if (req.method === "POST" && url.pathname === "/fishnet/acquire") {
      const body = await readJson(req, res);
      if (!body) return;
      const validation = validateFishnetEnvelope(body);
      if (validation) return json(res, 400, { error: validation });

      const workId = state.workQueue.shift();
      if (!workId) {
        res.statusCode = 204;
        return res.end();
      }
      const jobId = state.workById.get(workId);
      const job = state.jobs.get(jobId);
      const meta = state.workMetaById.get(workId);
      if (!job || !meta) {
        res.statusCode = 204;
        return res.end();
      }

      if (meta.type === "alternative") {
        const alt = job.alternativeReviews?.[meta.alternativeId];
        if (!alt) {
          res.statusCode = 204;
          return res.end();
        }
        alt.status = "acquired";
        saveState(state, dataFile);

        return json(res, 202, {
          work: { type: "analysis", id: workId, nodes: { sf16: 1500000, classical: 4050000 }, timeout: WORK_TIMEOUT_MS },
          game_id: job.id,
          position: alt.baseFen,
          variant: "standard",
          moves: alt.alternativeUci,
          skipPositions: [],
        });
      }

      job.status = "acquired";
      const skipPositions = [];
      for (let i = 0; i <= meta.end; i++) if (i < meta.start) skipPositions.push(i);
      saveState(state, dataFile);

      return json(res, 202, {
        work: { type: "analysis", id: workId, nodes: { sf16: 1500000, classical: 4050000 }, timeout: WORK_TIMEOUT_MS },
        game_id: jobId,
        position: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        variant: "standard",
        moves: job.uciMoves.slice(0, meta.end).join(" "),
        skipPositions,
      });
    }

    if (req.method === "POST" && url.pathname.startsWith("/fishnet/analysis/")) {
      const workId = url.pathname.slice("/fishnet/analysis/".length);
      const body = await readJson(req, res);
      if (!body) return;
      const validation = validateFishnetEnvelope(body);
      if (validation) return json(res, 400, { error: validation });
      if (!Array.isArray(body.analysis)) return json(res, 400, { error: "analysis array is required" });

      const job = getJobByWorkId(state, workId);
      if (!job) return json(res, 404, { error: "unknown work id" });
      const meta = state.workMetaById.get(workId);

      if (meta?.type === "alternative") {
        const alt = job.alternativeReviews?.[meta.alternativeId];
        if (!alt) return json(res, 404, { error: "unknown alternative review" });

        alt.status = "completed";
        alt.result = buildAlternativeResult(job, alt, body.analysis, body.stockfish ?? null);
        state.completedByWorkId.set(workId, job.id);
        saveState(state, dataFile);
        res.statusCode = 204;
        return res.end();
      }

      job.partialResults[workId] = { stockfish: body.stockfish ?? null, analysis: body.analysis, receivedAt: new Date().toISOString() };
      state.completedByWorkId.set(workId, job.id);

      const allDone = job.workIds.every((id) => !!job.partialResults[id]);
      if (allDone) {
        job.status = "completed";
        job.result = mergeChunkResults(job, state);
      }

      saveState(state, dataFile);
      res.statusCode = 204;
      return res.end();
    }

    if (req.method === "POST" && url.pathname.startsWith("/fishnet/move/")) {
      const workId = url.pathname.slice("/fishnet/move/".length);
      const body = await readJson(req, res);
      if (!body) return;
      const validation = validateFishnetEnvelope(body);
      if (validation) return json(res, 400, { error: validation });
      if (!body.move || typeof body.move.bestmove !== "string") return json(res, 400, { error: "move.bestmove is required" });
      const job = getJobByWorkId(state, workId);
      if (!job) return json(res, 404, { error: "unknown work id" });

      job.status = "completed";
      job.result = { type: "move", move: body.move, receivedAt: new Date().toISOString() };
      state.completedByWorkId.set(workId, job.id);
      saveState(state, dataFile);
      res.statusCode = 204;
      return res.end();
    }

    if (req.method === "POST" && url.pathname.startsWith("/fishnet/abort/")) {
      const workId = url.pathname.slice("/fishnet/abort/".length);
      const body = await readJson(req, res);
      if (!body) return;
      const validation = validateFishnetEnvelope(body);
      if (validation) return json(res, 400, { error: validation });
      const job = getJobByWorkId(state, workId);
      if (!job) {
        res.statusCode = 404;
        return res.end();
      }
      state.workQueue = state.workQueue.filter((id) => id !== workId);
      job.status = "aborted";
      job.result = { type: "abort", receivedAt: new Date().toISOString() };
      saveState(state, dataFile);
      res.statusCode = 204;
      return res.end();
    }

    if (req.method === "GET" && url.pathname === "/fishnet/status") {
      const queued = state.workQueue.length;
      const acquiredJobs = [...state.jobs.values()].filter((j) => j.status === "acquired").length;
      const acquiredAlternatives = [...state.jobs.values()].reduce((count, job) => {
        const alternatives = Object.values(job.alternativeReviews ?? {});
        return count + alternatives.filter((alt) => alt.status === "acquired").length;
      }, 0);
      const acquired = acquiredJobs + acquiredAlternatives;
      return json(res, 200, { analysis: { user: { acquired, queued, oldest: 0 }, system: { acquired: 0, queued: 0, oldest: 0 } } });
    }

    return json(res, 404, { error: "not found" });
  }

  return {
    handler,
    state,
    reset() {
      state.jobs.clear();
      state.workQueue.length = 0;
      state.workById.clear();
      state.workMetaById.clear();
      state.completedByWorkId.clear();
      saveState(state, dataFile);
    },
  };
}

function mergeChunkResults(job, state) {
  const merged = new Array((job.uciMoves?.length ?? 0) + 1).fill(null);
  for (const workId of job.workIds) {
    const part = job.partialResults[workId];
    const meta = state.workMetaById.get(workId);
    if (!part || !meta) continue;
    for (let i = 0; i < part.analysis.length; i++) {
      const globalIndex = i;
      if (globalIndex < meta.start || globalIndex > meta.end) continue;
      const row = part.analysis[i];
      if (row && !row.skipped) {
        merged[globalIndex] = row;
      }
    }
  }
  const analysis = merged;
  const review = buildReview(job, analysis);
  return {
    type: "analysis",
    analysis,
    review,
    chunkCount: job.workIds.length,
    receivedAt: new Date().toISOString(),
  };
}

function buildReview(job, analysis) {
  const moves = Array.isArray(job.uciMoves) ? job.uciMoves : [];
  const positions = buildPositionTimeline(moves);
  const evals = analysis.map((row, ply) => evalToWhiteCp(row, ply));
  const moveReviews = [];
  const mistakes = [];

  for (let i = 0; i < moves.length; i++) {
    const before = evals[i];
    const after = evals[i + 1];
    if (before === null || after === null) continue;

    const mover = i % 2 === 0 ? "white" : "black";
    const beforeForMover = mover === "white" ? before : -before;
    const afterForMover = mover === "white" ? after : -after;
    const loss = Math.max(0, beforeForMover - afterForMover);
    const classification = classifyMove(loss);
    const severity = mistakeSeverity(classification);
    const review = {
      ply: i + 1,
      moveNumber: Math.floor(i / 2) + 1,
      move: moves[i],
      san: job.sanMoves?.[i] ?? moves[i],
      side: mover,
      lossCp: Math.round(loss),
      classification,
      evalBeforeCp: Math.round(before),
      evalAfterCp: Math.round(after),
    };
    moveReviews.push(review);
    if (!severity) continue;

    mistakes.push({
      ...review,
      severity,
    });
  }

  return {
    startFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    moves,
    positions,
    moveReviews,
    overview: buildReviewOverview(moveReviews, evals),
    mistakes,
  };
}

function buildPositionTimeline(moves) {
  const chess = new Chess();
  const timeline = [{ ply: 0, fen: chess.fen() }];
  for (let i = 0; i < moves.length; i++) {
    const move = moves[i];
    const parsed = parseUciMove(move);
    if (!parsed) break;
    try {
      chess.move(parsed);
      timeline.push({ ply: i + 1, fen: chess.fen() });
    } catch {
      break;
    }
  }
  return timeline;
}

function parseUciMove(uci) {
  if (typeof uci !== "string") return null;
  const m = uci.match(/^([a-h][1-8])([a-h][1-8])([qrbn])?$/i);
  if (!m) return null;
  return { from: m[1], to: m[2], promotion: m[3] ? m[3].toLowerCase() : undefined };
}

function parseMoveFromFen(fen, input) {
  const chess = new Chess(fen);
  const raw = String(input ?? "").trim();
  if (!raw) return null;

  const uci = parseUciMove(raw);
  const attempts = uci ? [uci, raw] : [raw];
  for (const attempt of attempts) {
    try {
      const move = chess.move(attempt, { sloppy: true });
      if (!move) continue;
      return {
        uci: `${move.from}${move.to}${move.promotion ?? ""}`,
        san: move.san,
      };
    } catch {
      // Try the next supported notation.
    }
  }
  return null;
}

function buildAlternativeResult(job, alt, analysis, stockfish) {
  const baseChess = new Chess(alt.baseFen);
  const played = parseUciMove(alt.alternativeUci);
  let afterFen = null;
  if (played) {
    try {
      baseChess.move(played);
      afterFen = baseChess.fen();
    } catch {
      afterFen = null;
    }
  }

  const mistake = job.result?.review?.mistakes?.find((m) => m.ply === alt.mistakePly) ?? null;
  const rowAfterAlternative = analysis[1] && !analysis[1]?.skipped ? analysis[1] : analysis.find((row) => row && !row.skipped) ?? null;
  const alternativeAfterCp = rowAfterAlternative && afterFen ? evalToWhiteCpFromFen(rowAfterAlternative, afterFen) : null;
  const originalAfterCp = typeof mistake?.evalAfterCp === "number" ? mistake.evalAfterCp : null;
  const mover = mistake?.side ?? (sideToMoveFromFen(alt.baseFen) === "w" ? "white" : "black");

  let improvementCp = null;
  if (alternativeAfterCp !== null && originalAfterCp !== null) {
    const altForMover = mover === "white" ? alternativeAfterCp : -alternativeAfterCp;
    const originalForMover = mover === "white" ? originalAfterCp : -originalAfterCp;
    improvementCp = Math.round(altForMover - originalForMover);
  }

  return {
    type: "alternative",
    stockfish,
    analysis,
    afterFen,
    originalAfterCp,
    alternativeAfterCp: alternativeAfterCp === null ? null : Math.round(alternativeAfterCp),
    improvementCp,
    verdict: improvementCp === null ? "unknown" : improvementCp > 20 ? "better" : improvementCp < -20 ? "worse" : "similar",
    receivedAt: new Date().toISOString(),
  };
}

function evalToWhiteCp(row, ply) {
  if (!row || typeof row !== "object" || !row.score) return null;
  let cp = null;
  if (typeof row.score.cp === "number") cp = row.score.cp;
  if (typeof row.score.mate === "number") cp = row.score.mate > 0 ? 10000 : -10000;
  if (cp === null) return null;
  // Convert side-to-move eval to white-perspective eval.
  return ply % 2 === 0 ? cp : -cp;
}

function evalToWhiteCpFromFen(row, fen) {
  if (!row || typeof row !== "object" || !row.score) return null;
  let cp = null;
  if (typeof row.score.cp === "number") cp = row.score.cp;
  if (typeof row.score.mate === "number") cp = row.score.mate > 0 ? 10000 : -10000;
  if (cp === null) return null;
  return sideToMoveFromFen(fen) === "w" ? cp : -cp;
}

function sideToMoveFromFen(fen) {
  return String(fen).split(/\s+/)[1] === "b" ? "b" : "w";
}

function classifyMove(lossCp) {
  if (lossCp >= 180) return "blunder";
  if (lossCp >= 90) return "mistake";
  if (lossCp >= 40) return "inaccuracy";
  if (lossCp >= 25) return "good";
  if (lossCp >= 10) return "excellent";
  return "best";
}

function mistakeSeverity(classification) {
  if (classification === "blunder") return "blunder";
  if (classification === "mistake") return "mistake";
  if (classification === "inaccuracy") return "inaccuracy";
  return null;
}

function classifyLoss(lossCp) {
  return mistakeSeverity(classifyMove(lossCp));
}

function buildReviewOverview(moveReviews, evals) {
  const categories = ["best", "excellent", "good", "inaccuracy", "mistake", "blunder"];
  const bySide = {
    white: Object.fromEntries(categories.map((category) => [category, 0])),
    black: Object.fromEntries(categories.map((category) => [category, 0])),
  };
  const lossBySide = { white: [], black: [] };

  for (const review of moveReviews) {
    bySide[review.side][review.classification] += 1;
    lossBySide[review.side].push(review.lossCp);
  }

  return {
    accuracy: {
      white: estimateAccuracy(lossBySide.white),
      black: estimateAccuracy(lossBySide.black),
    },
    counts: bySide,
    evals: evals.map((cp) => (typeof cp === "number" ? Math.round(Math.max(-1000, Math.min(1000, cp))) : null)),
  };
}

function estimateAccuracy(losses) {
  if (!losses.length) return null;
  const averagePenalty = losses.reduce((sum, loss) => sum + Math.min(350, Math.max(0, loss)), 0) / losses.length;
  return Math.max(0, Math.min(100, Number((100 - averagePenalty / 3.5).toFixed(1))));
}

function getChunkProgress(job) {
  const totalChunks = Array.isArray(job.workIds) ? job.workIds.length : 0;
  const completedChunks = job.partialResults ? Object.keys(job.partialResults).length : 0;
  return { completedChunks, totalChunks };
}

function hydrateJob(job) {
  job.players = job.players ?? playersFromPgn(job.pgn);
  job.playedDate = job.playedDate ?? playedDateFromPgn(job.pgn);
  if (job.result?.type === "analysis" && Array.isArray(job.result.analysis) && !job.result.review?.moveReviews) {
    job.result.review = buildReview(job, job.result.analysis);
  }
  return job;
}

function compareJobsForList(a, b, sortBy, sort) {
  const primaryA = sortBy === "playedDate" ? jobPlayedDateSortValue(a) : String(a.createdAt ?? "");
  const primaryB = sortBy === "playedDate" ? jobPlayedDateSortValue(b) : String(b.createdAt ?? "");
  const primary = String(primaryA).localeCompare(String(primaryB));
  const secondary = String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? ""));
  const result = primary || secondary;
  return sort === "asc" ? result : -result;
}

function jobPlayedDateSortValue(job) {
  return String(job.playedDate ?? playedDateFromPgn(job.pgn) ?? "");
}

function getJobByWorkId(state, workId) {
  const jobId = state.workById.get(workId);
  if (!jobId) return null;
  return state.jobs.get(jobId) ?? null;
}

function json(res, code, payload) {
  res.statusCode = code;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(payload));
}

function serveFile(res, filePath, contentType) {
  if (!fs.existsSync(filePath)) {
    res.statusCode = 404;
    return res.end("not found");
  }
  res.statusCode = 200;
  res.setHeader("content-type", contentType);
  res.end(fs.readFileSync(filePath));
}

function loadState(state, dataFile) {
  if (!fs.existsSync(dataFile)) return;
  const raw = fs.readFileSync(dataFile, "utf8");
  if (!raw.trim()) return;
  const parsed = JSON.parse(raw);
  for (const job of parsed.jobs ?? []) {
    job.players = job.players ?? playersFromPgn(job.pgn);
    job.playedDate = job.playedDate ?? playedDateFromPgn(job.pgn);
    state.jobs.set(job.id, job);
  }
  state.workQueue = parsed.workQueue ?? [];
  for (const [workId, jobId] of parsed.workById ?? []) state.workById.set(workId, jobId);
  for (const [workId, meta] of parsed.workMetaById ?? []) state.workMetaById.set(workId, meta);
  for (const [workId, jobId] of parsed.completedByWorkId ?? []) state.completedByWorkId.set(workId, jobId);
}

function saveState(state, dataFile) {
  const dir = path.dirname(dataFile);
  fs.mkdirSync(dir, { recursive: true });
  const serialized = {
    jobs: [...state.jobs.values()],
    workQueue: state.workQueue,
    workById: [...state.workById.entries()],
    workMetaById: [...state.workMetaById.entries()],
    completedByWorkId: [...state.completedByWorkId.entries()],
  };
  fs.writeFileSync(dataFile, JSON.stringify(serialized, null, 2), "utf8");
}

async function readJson(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    json(res, 400, { error: "invalid json" });
    return null;
  }
}
