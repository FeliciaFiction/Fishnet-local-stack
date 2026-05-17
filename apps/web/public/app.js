import LichessPgnViewer from '/vendor/pgn-viewer/dist/lichess-pgn-viewer.min.js';
import { Chessground } from '/vendor/chessground/dist/chessground.js';

const UI_BUILD = 'alternatives-board-2026-05-14-1';
document.title = `Fishnet Private Stack (${UI_BUILD})`;

const TOP_SWING_MOVE_COUNT_PER_SIDE = 3;
const FOCUS_TOP_SWINGS_STORAGE_KEY = 'fishnetFocusTopSwings';

let currentPage = 1;
const pageSize = 5;
let selectedReview = null;
let lpv = null;
let selectedJobId = null;
let currentDetail = null;
let currentPgn = null;
let selectedMistake = null;
let selectedPly = 0;
let alternativeGround = null;
let focusTopSwings = loadFocusTopSwingsPreference();
let showMistakes = false;
let showAnalysisRows = false;

const REVIEW_STYLES = {
  best: { label: 'Best', icon: '★', color: '#75b84a' },
  excellent: { label: 'Excellent', icon: '👍', color: '#78a85d' },
  good: { label: 'Good', icon: '✓', color: '#89a66b' },
  inaccuracy: { label: 'Inaccuracy', icon: '?!', color: '#e3b52f' },
  mistake: { label: 'Mistake', icon: '?', color: '#f39b50' },
  blunder: { label: 'Blunder', icon: '??', color: '#f05249' },
};

function forceViewerTheme(host) {
  const lpvRoots = host.querySelectorAll('.lpv');
  lpvRoots.forEach((lpvRoot) => {
    lpvRoot.style.setProperty('--board-color', '#f0d9b5');
    lpvRoot.style.setProperty('--c-lpv-bg-movelist', '#2b2926');
    lpvRoot.style.setProperty('--c-lpv-current-move', '#3b82c4');
    lpvRoot.style.setProperty('--c-lpv-move-hover', '#3a3632');
    lpvRoot.style.setProperty('--c-lpv-font', '#cfcac2');
    lpvRoot.style.setProperty('--c-lpv-font-shy', '#8f8a82');
  });

  const boards = document.querySelectorAll('cg-board');
  boards.forEach((board) => {
    board.style.setProperty(
      'background-image',
      'repeating-conic-gradient(#b58863 0% 25%, #f0d9b5 0% 50%)',
      'important',
    );
    board.style.setProperty('background-size', '25% 25%', 'important');
    board.style.setProperty('background-position', '0 0', 'important');
    board.style.setProperty('background-repeat', 'repeat', 'important');
    board.style.setProperty('background-color', '#f0d9b5', 'important');
    board.style.setProperty('filter', 'none', 'important');
  });
}

function installViewerStyleObserver() {
  const host = document.getElementById('pgnViewer');
  if (!host || host.dataset.observed === '1') return;
  host.dataset.observed = '1';
  const observer = new MutationObserver(() => {
    forceViewerTheme(host);
    scheduleSidebarSync();
  });
  observer.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });

  // Flip/menu actions can trigger async re-renders; force re-apply after click.
  host.addEventListener(
    'click',
    () => {
      forceViewerTheme(host);
      scheduleSidebarSync();
      setTimeout(() => forceViewerTheme(host), 0);
      setTimeout(() => {
        forceViewerTheme(host);
        syncSidebarToBoard();
      }, 50);
      setTimeout(() => {
        forceViewerTheme(host);
        syncSidebarToBoard();
      }, 150);
      setTimeout(() => {
        forceViewerTheme(host);
        syncSidebarToBoard();
      }, 300);
    },
    true,
  );
}

async function refreshJobs() {
  const status = document.getElementById('statusFilter').value;
  const params = new URLSearchParams({
    page: String(currentPage),
    pageSize: String(pageSize),
    sortBy: 'playedDate',
    sort: 'desc',
  });
  if (status) params.set('status', status);

  const res = await fetch(`/api/jobs?${params.toString()}`);
  const data = await res.json();
  const tbody = document.getElementById('jobs');
  tbody.innerHTML = '';
  document.getElementById('pageInfo').textContent = `page ${data.page} of ${Math.max(1, Math.ceil(data.total / data.pageSize))}`;

  for (const job of data.jobs) {
    const tr = document.createElement('tr');
    const players = job.players ?? {};
    const label = `${players.white ?? 'White'} vs ${players.black ?? 'Black'}`;
    tr.innerHTML = `
      <td><a href="#" data-id="${job.id}"></a></td>
      <td>${job.playedDate || ''}</td>
      <td>${job.status}</td>
      <td>${job.completedChunks}/${job.totalChunks}</td>
      <td><button class="danger deleteReview" type="button">Delete</button></td>
    `;
    const link = tr.querySelector('a');
    link.textContent = label;
    link.addEventListener('click', async (e) => {
      e.preventDefault();
      await selectReview(job.id);
    });
    tr.querySelector('.deleteReview').addEventListener('click', async () => {
      await deleteReview(job.id, label);
    });
    tbody.appendChild(tr);
  }
}

async function selectReview(jobId) {
  const detailRes = await fetch(`/api/jobs/${jobId}`);
  const detail = await detailRes.json();
  selectedJobId = jobId;
  selectedPly = 0;
  renderAnalysis(detail);
}

async function deleteReview(jobId, label) {
  const confirmed = window.confirm(`Delete game review "${label}"?`);
  if (!confirmed) return;
  const res = await fetch(`/api/jobs/${jobId}`, { method: 'DELETE' });
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    window.alert(payload.error ?? 'Failed to delete game review.');
    return;
  }
  if (selectedJobId === jobId) {
    selectedJobId = null;
    currentDetail = null;
    selectedReview = null;
    selectedMistake = null;
    selectedPly = 0;
    document.getElementById('resultMeta').textContent = 'No job selected.';
    renderPgnViewer(null);
    renderReviewOverview();
    renderSideMoveReview();
    renderMistakes();
    renderSelectedMistake();
  }
  await refreshJobs();
}

function renderPgnViewer(pgn, options = {}) {
  let oldHost = document.getElementById('pgnViewer');
  if (!oldHost) {
    const boardHost = document.getElementById('reviewBoardHost');
    if (!boardHost) return;
    oldHost = document.createElement('div');
    oldHost.id = 'pgnViewer';
    boardHost.prepend(oldHost);
  }
  const host = oldHost.cloneNode(false);
  oldHost.replaceWith(host);
  installViewerStyleObserver();
  host.classList.remove('muted');
  host.replaceChildren();
  lpv = null;
  currentPgn = pgn;
  if (!pgn || typeof pgn !== 'string') {
    host.innerHTML = '<div class="boardFallback muted">No PGN available for this job.</div>';
    return;
  }
  try {
    const mount = document.createElement('div');
    host.appendChild(mount);
    lpv = LichessPgnViewer(mount, {
      pgn,
      orientation: 'white',
      initialPly: options.initialPly ?? selectedPly ?? 0,
      showPlayers: false,
      showClocks: false,
      showMoves: 'right',
      classes: 'lpv-theme-local',
    });
    installViewerNavigationSync();
    installViewerControlSync(host);
    forceViewerTheme(host);
    requestAnimationFrame(() => {
      forceViewerTheme(host);
      installViewerControlSync(host);
    });
    setTimeout(() => {
      forceViewerTheme(host);
      installViewerControlSync(host);
    }, 50);
    setTimeout(() => {
      forceViewerTheme(host);
      installViewerControlSync(host);
    }, 200);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    host.innerHTML = `<div class="boardFallback muted">Failed to initialize PGN viewer: ${msg}</div>`;
  }
}

function installViewerControlSync(host) {
  if (!host || host.dataset.controlsSynced === '1') return;
  host.dataset.controlsSynced = '1';
  host.addEventListener('click', handleViewerControlClick, true);
  host.addEventListener('pointerup', () => scheduleSidebarSync(), true);
}

function installViewerNavigationSync() {
  if (!lpv || lpv.__fishnetNavigationSynced) return;
  lpv.__fishnetNavigationSynced = true;

  if (typeof lpv.toPath === 'function') {
    const originalToPath = lpv.toPath.bind(lpv);
    lpv.toPath = (...args) => {
      const result = originalToPath(...args);
      scheduleSidebarSync();
      return result;
    };
  }

  if (typeof lpv.goTo === 'function') {
    const originalGoTo = lpv.goTo.bind(lpv);
    lpv.goTo = (...args) => {
      const result = originalGoTo(...args);
      scheduleSidebarSync();
      return result;
    };
  }
}

function handleViewerControlClick(event) {
  const button = event.target?.closest?.('.lpv__controls button');
  if (!button) {
    scheduleSidebarSync();
    return;
  }

  const reviews = selectedReview?.moveReviews ?? [];
  const maxPly = reviews.length;
  if (button.classList.contains('lpv__controls__goto--prev')) {
    setSidebarSelectedPly(Math.max(0, selectedPly - 1));
  } else if (button.classList.contains('lpv__controls__goto--next')) {
    setSidebarSelectedPly(Math.min(maxPly, selectedPly + 1));
  } else if (button.classList.contains('lpv__controls__goto--first')) {
    setSidebarSelectedPly(0);
  } else if (button.classList.contains('lpv__controls__goto--last')) {
    setSidebarSelectedPly(maxPly);
  }

  scheduleSidebarSync();
}

function jumpToPly(ply) {
  selectedPly = ply;
  if (lpv?.game?.pathAtMainlinePly && typeof lpv.toPath === 'function') {
    const path = lpv.game.pathAtMainlinePly(ply);
    lpv.toPath(path);
    const host = document.getElementById('pgnViewer');
    if (host) {
      forceViewerTheme(host);
      setTimeout(() => {
        forceViewerTheme(host);
      }, 50);
    }
    renderSideMoveReview();
    return;
  }
  renderPgnViewer(currentPgn, { initialPly: ply });
  renderSideMoveReview();
}

function renderAnalysis(detail) {
  currentDetail = detail;
  selectedJobId = detail?.id ?? selectedJobId;
  const meta = document.getElementById('resultMeta');
  const tbody = document.getElementById('analysisRows');
  tbody.innerHTML = '';
  renderAnalysisRowsVisibility();

  meta.textContent = `Status: ${detail.status} | Chunks: ${detail.completedChunks}/${detail.totalChunks}`;
  const analysis = detail?.result?.analysis;
  selectedReview = detail?.result?.review ?? null;
  selectedMistake = null;
  renderPgnViewer(detail?.pgn, { initialPly: 0 });

  renderReviewOverview();
  renderSideMoveReview();
  renderMistakes();
  renderSelectedMistake();

  if (!Array.isArray(analysis) || analysis.length === 0) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td colspan="4" class="muted">No analysis rows available yet.</td>';
    tbody.appendChild(tr);
    return;
  }

  analysis.forEach((row, idx) => {
    if (!row || row.skipped) return;
    const tr = document.createElement('tr');
    const score = row?.score?.cp !== undefined ? `cp ${row.score.cp}` : (row?.score?.mate !== undefined ? `mate ${row.score.mate}` : '');
    tr.innerHTML = `<td>${idx}</td><td>${row?.depth ?? ''}</td><td>${score}</td><td>${row?.pv ?? ''}</td>`;
    tbody.appendChild(tr);
  });

  if (!tbody.children.length) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td colspan="4" class="muted">No non-skipped analysis rows available yet.</td>';
    tbody.appendChild(tr);
  }
}

function renderAnalysisRowsVisibility() {
  const section = document.getElementById('analysisSection');
  if (!section) return;
  section.classList.toggle('hidden', !showAnalysisRows);
}

function renderMistakes() {
  renderMistakesVisibility();
  if (!showMistakes) return;
  const list = document.getElementById('mistakeList');
  list.innerHTML = '';
  const mistakes = selectedReview?.mistakes ?? [];
  if (!mistakes.length) {
    const li = document.createElement('li');
    li.textContent = 'No significant mistakes detected yet.';
    li.className = 'muted';
    list.appendChild(li);
    return;
  }
  for (const m of mistakes) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `mistakeButton secondary${selectedMistake?.ply === m.ply ? ' active' : ''}`;
    button.dataset.ply = String(m.ply);
    button.textContent = `${m.severity.toUpperCase()} ${m.side} ply ${m.ply} (${m.move}, -${m.lossCp}cp)`;
    button.addEventListener('click', () => selectMistake(m));
    li.appendChild(button);
    list.appendChild(li);
  }
}

function renderMistakesVisibility() {
  const section = document.getElementById('mistakesSection');
  if (!section) return;
  section.classList.toggle('hidden', !showMistakes);
  if (!showMistakes) {
    selectedMistake = null;
    const list = document.getElementById('mistakeList');
    if (list) list.innerHTML = '';
    renderSelectedMistake();
  }
}

function renderReviewOverview() {
  const host = document.getElementById('reviewOverview');
  if (!host) return;
  const overview = selectedReview?.overview;
  if (!overview) {
    host.classList.add('hidden');
    host.innerHTML = '';
    return;
  }

  host.classList.remove('hidden');
  const whiteAccuracy = overview.accuracy?.white ?? '?';
  const blackAccuracy = overview.accuracy?.black ?? '?';
  const counts = overview.counts ?? {};
  const graph = renderEvalGraph(overview.evals ?? []);

  host.innerHTML = `
    <div class="evalGraph">${graph}</div>
    <div class="accuracyGrid">
      <strong>Accuracy</strong>
      <span class="accuracyValue">${whiteAccuracy}</span>
      <span class="accuracyValue">${blackAccuracy}</span>
    </div>
    <div class="categoryRows">
      ${Object.entries(REVIEW_STYLES).map(([key, style]) => `
        <strong><span class="categoryIcon" style="background:${style.color}">${style.icon}</span>${style.label}</strong>
        <span>${counts.white?.[key] ?? 0}</span>
        <span>${counts.black?.[key] ?? 0}</span>
      `).join('')}
    </div>
  `;
}

function renderSideMoveReview() {
  const host = document.getElementById('reviewMovesPane');
  if (!host) return;
  host.innerHTML = '';
  const reviews = selectedReview?.moveReviews ?? [];
  if (!reviews.length) return;
  const markedPlys = focusTopSwings ? topSwingPlySet(reviews) : null;

  const table = document.createElement('div');
  table.className = 'reviewMovesTable';
  for (let i = 0; i < reviews.length; i += 2) {
    const white = reviews[i];
    const black = reviews[i + 1];
    const moveNo = document.createElement('div');
    moveNo.className = 'moveNo';
    moveNo.textContent = `${Math.floor(i / 2) + 1}.`;
    table.appendChild(moveNo);
    table.appendChild(renderSideMoveButton(white, markedPlys));
    table.appendChild(black ? renderSideMoveButton(black, markedPlys) : document.createElement('div'));
  }
  host.appendChild(table);
  scrollSelectedMoveIntoView();
}

function renderSideMoveButton(review, markedPlys) {
  const style = REVIEW_STYLES[review.classification] ?? REVIEW_STYLES.good;
  const isMarked = !markedPlys || markedPlys.has(review.ply);
  const signedSwing = signedEvalSwingCp(review);
  const swing = reviewSwingCp(review);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `sideMoveButton${selectedPly === review.ply ? ' active' : ''}${isMarked ? '' : ' unmarked'}`;
  button.dataset.ply = String(review.ply);
  button.title = isMarked
    ? `${style.label}: ${review.lossCp}cp loss, ${formatSignedCp(signedSwing)} score swing`
    : `Unmarked: ${formatSignedCp(signedSwing)} score swing`;
  button.addEventListener('click', () => {
    selectedPly = review.ply;
    jumpToPly(review.ply);
    renderSideMoveReview();
  });

  if (isMarked) {
    const badge = document.createElement('span');
    badge.className = 'moveBadge moveQualityBadge';
    badge.style.background = style.color;
    badge.textContent = style.icon;
    badge.title = `${swing}cp swing`;
    button.appendChild(badge);
  }

  const text = document.createElement('span');
  text.className = `moveText${isMarked ? ` ${moveTextClass(review)}` : ''}`;
  text.textContent = review.san ?? review.move;
  button.appendChild(text);
  return button;
}

function loadFocusTopSwingsPreference() {
  try {
    return window.localStorage.getItem(FOCUS_TOP_SWINGS_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

function saveFocusTopSwingsPreference(value) {
  try {
    window.localStorage.setItem(FOCUS_TOP_SWINGS_STORAGE_KEY, value ? '1' : '0');
  } catch {
    // The toggle still works for this page load when storage is unavailable.
  }
}

function topSwingPlySet(reviews) {
  const markedPlys = new Set();
  for (const side of ['white', 'black']) {
    reviews
      .map((review) => ({ review, swing: reviewSwingCp(review) }))
      .filter(({ review, swing }) => review.side === side && Number.isFinite(swing) && swing > 0)
      .sort((a, b) => b.swing - a.swing || a.review.ply - b.review.ply)
      .slice(0, TOP_SWING_MOVE_COUNT_PER_SIDE)
      .forEach(({ review }) => markedPlys.add(review.ply));
  }
  return markedPlys;
}

function signedEvalSwingCp(review) {
  if (typeof review?.evalBeforeCp === 'number' && typeof review?.evalAfterCp === 'number') {
    return Math.round(review.evalAfterCp - review.evalBeforeCp);
  }
  return typeof review?.lossCp === 'number' ? -Math.round(review.lossCp) : 0;
}

function reviewSwingCp(review) {
  return Math.abs(signedEvalSwingCp(review));
}

function formatSignedCp(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '?';
  return `${value > 0 ? '+' : ''}${Math.round(value)}cp`;
}

function moveTextClass(review) {
  if (review.classification === 'blunder') return 'blunder';
  if (review.lossCp >= 40) return 'bad';
  if (review.classification === 'best') return 'best';
  if (review.classification === 'excellent') return 'excellent';
  if (review.classification === 'good') return 'good';
  return '';
}

function scrollSelectedMoveIntoView() {
  const selected = document.querySelector('#reviewMovesPane .sideMoveButton.active');
  const pane = document.getElementById('reviewMovesPane');
  if (!selected || !pane) return;

  const paneRect = pane.getBoundingClientRect();
  const selectedRect = selected.getBoundingClientRect();
  const padding = 12;

  if (selectedRect.top < paneRect.top + padding) {
    pane.scrollTop -= (paneRect.top + padding) - selectedRect.top;
  } else if (selectedRect.bottom > paneRect.bottom - padding) {
    pane.scrollTop += selectedRect.bottom - (paneRect.bottom - padding);
  }
}

function boardCurrentPly() {
  if (typeof lpv?.curData === 'function') {
    const data = lpv.curData();
    if (typeof data?.ply === 'number') return data.ply;
    if (lpv?.path?.empty?.()) return 0;
  }
  return null;
}

function syncSidebarToBoard() {
  const ply = boardCurrentPly();
  if (ply === null || ply === selectedPly) return;
  setSidebarSelectedPly(ply);
}

function setSidebarSelectedPly(ply) {
  selectedPly = ply;
  document.querySelectorAll('#reviewMovesPane .sideMoveButton').forEach((button) => {
    button.classList.toggle('active', Number(button.dataset.ply) === selectedPly);
  });
  scrollSelectedMoveIntoView();
}

function scheduleSidebarSync() {
  setTimeout(syncSidebarToBoard, 0);
  setTimeout(syncSidebarToBoard, 50);
}

function renderEvalGraph(evals) {
  const points = evals
    .map((cp, idx) => cp === null ? null : [idx, Math.max(-1000, Math.min(1000, cp))])
    .filter(Boolean);
  if (points.length < 2) return '';

  const width = 640;
  const height = 74;
  const xFor = (idx) => points.length === 1 ? 0 : (idx / (points.length - 1)) * width;
  const yFor = (cp) => height / 2 - (cp / 1000) * (height / 2 - 5);
  const path = points.map(([idx, cp], pointIdx) => `${pointIdx ? 'L' : 'M'} ${xFor(idx)} ${yFor(cp)}`).join(' ');
  const area = `${path} L ${width} ${height} L 0 ${height} Z`;
  return `
    <svg viewBox="0 0 ${width} ${height}" width="100%" height="74" preserveAspectRatio="none" aria-hidden="true">
      <rect width="${width}" height="${height}" fill="#3a3631"></rect>
      <path d="${area}" fill="#f4f0ea"></path>
      <path d="${path}" fill="none" stroke="#f4f0ea" stroke-width="2"></path>
      <line x1="0" y1="${height / 2}" x2="${width}" y2="${height / 2}" stroke="#77716a" stroke-width="1"></line>
    </svg>
  `;
}

function selectMistake(mistake) {
  selectedMistake = mistake;
  jumpToPly(mistake.ply);
  renderMistakes();
  renderSideMoveReview();
  renderSelectedMistake();
}

function renderSelectedMistake() {
  const panel = document.getElementById('mistakeDetail');
  const summary = document.getElementById('mistakeSummary');
  const status = document.getElementById('alternativeStatus');
  const results = document.getElementById('alternativeResults');
  const input = document.getElementById('alternativeMove');
  if (!panel || !summary || !status || !results || !input) return;

  if (!selectedMistake) {
    panel.classList.add('hidden');
    summary.textContent = '';
    status.textContent = '';
    results.innerHTML = '';
    const board = document.getElementById('alternativeBoard');
    if (board) board.innerHTML = '';
    alternativeGround = null;
    return;
  }

  panel.classList.remove('hidden');
  renderAlternativeBoard();
  summary.textContent =
    `${selectedMistake.severity.toUpperCase()} for ${selectedMistake.side}: ${selectedMistake.move} at ply ${selectedMistake.ply}. ` +
    `Eval changed from ${formatCp(selectedMistake.evalBeforeCp)} to ${formatCp(selectedMistake.evalAfterCp)} ` +
    `(${selectedMistake.lossCp}cp loss).`;

  const alternatives = Object.values(currentDetail?.alternativeReviews ?? {})
    .filter((alt) => alt.mistakePly === selectedMistake.ply)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  status.textContent = alternatives.some((alt) => alt.status !== 'completed')
    ? 'Waiting for fishnet to finish one or more alternative checks...'
    : '';
  results.innerHTML = '';

  if (!alternatives.length) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'No alternatives checked for this mistake yet.';
    results.appendChild(empty);
    return;
  }

  for (const alt of alternatives) {
    const row = document.createElement('div');
    const improvement = alt.result?.improvementCp;
    const verdict = alt.result?.verdict ?? alt.status;
    row.textContent = `${alt.alternativeSan || alt.alternativeMove} (${alt.alternativeUci}) - ${verdict}` +
      (typeof improvement === 'number' ? `, ${improvement >= 0 ? '+' : ''}${improvement}cp` : '');
    results.appendChild(row);
  }
}

function renderAlternativeBoard() {
  const board = document.getElementById('alternativeBoard');
  const input = document.getElementById('alternativeMove');
  const status = document.getElementById('alternativeStatus');
  if (!board || !selectedMistake) return;

  const basePosition = selectedReview?.positions?.find((p) => p.ply === selectedMistake.ply - 1);
  const fen = basePosition?.fen;
  if (!fen) {
    board.innerHTML = '';
    alternativeGround = null;
    return;
  }

  board.innerHTML = '';
  const side = selectedMistake.side === 'black' ? 'black' : 'white';
  alternativeGround = Chessground(board, {
    fen,
    orientation: side,
    turnColor: side,
    movable: {
      free: true,
      color: side,
      showDests: false,
      events: {
        after: (orig, dest) => {
          const uci = `${orig}${dest}`;
          if (input) input.value = uci;
          if (status) status.textContent = `Selected ${uci}. Click Check Alternative to ask fishnet.`;
        },
      },
    },
    draggable: { enabled: true },
    selectable: { enabled: true },
    highlight: { lastMove: true, check: true },
  });
  forceViewerTheme(board);
}

function resetAlternativeBoard() {
  const input = document.getElementById('alternativeMove');
  const status = document.getElementById('alternativeStatus');
  if (input) input.value = '';
  if (status) status.textContent = '';
  renderAlternativeBoard();
}

function formatCp(value) {
  return typeof value === 'number' ? `${value > 0 ? '+' : ''}${value}cp` : '?';
}

async function refreshSelectedJob() {
  if (!selectedJobId) return;
  const keepMistakePly = selectedMistake?.ply ?? null;
  const detailRes = await fetch(`/api/jobs/${selectedJobId}`);
  const detail = await detailRes.json();
  renderAnalysis(detail);
  if (keepMistakePly) {
    const mistake = detail?.result?.review?.mistakes?.find((m) => m.ply === keepMistakePly);
    if (mistake) {
      selectedMistake = mistake;
      renderMistakes();
      renderSelectedMistake();
    }
  }
}

document.getElementById('submit').addEventListener('click', async () => {
  const pgn = document.getElementById('pgn').value;
  const res = await fetch('/api/jobs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pgn }),
  });
  const data = await res.json();
  document.getElementById('submitResult').textContent = `Queued job ${data.id} (${data.chunkCount} chunks)`;
  currentPage = 1;
  await refreshJobs();
});

document.getElementById('statusFilter').addEventListener('change', async () => {
  currentPage = 1;
  await refreshJobs();
});

document.getElementById('prevPage').addEventListener('click', async () => {
  if (currentPage > 1) {
    currentPage -= 1;
    await refreshJobs();
  }
});

document.getElementById('nextPage').addEventListener('click', async () => {
  currentPage += 1;
  await refreshJobs();
});

document.getElementById('resetAlternativeBoard').addEventListener('click', resetAlternativeBoard);

const focusTopSwingsToggle = document.getElementById('focusTopSwings');
if (focusTopSwingsToggle) {
  focusTopSwingsToggle.checked = focusTopSwings;
  focusTopSwingsToggle.addEventListener('change', () => {
    focusTopSwings = focusTopSwingsToggle.checked;
    saveFocusTopSwingsPreference(focusTopSwings);
    renderSideMoveReview();
  });
}

const showMistakesToggle = document.getElementById('showMistakes');
if (showMistakesToggle) {
  showMistakesToggle.checked = showMistakes;
  showMistakesToggle.addEventListener('change', () => {
    showMistakes = showMistakesToggle.checked;
    renderMistakes();
    renderSelectedMistake();
  });
}

const showAnalysisRowsToggle = document.getElementById('showAnalysisRows');
if (showAnalysisRowsToggle) {
  showAnalysisRowsToggle.checked = showAnalysisRows;
  showAnalysisRowsToggle.addEventListener('change', () => {
    showAnalysisRows = showAnalysisRowsToggle.checked;
    renderAnalysisRowsVisibility();
  });
}

document.getElementById('checkAlternative').addEventListener('click', async () => {
  if (!selectedJobId || !selectedMistake) return;
  const input = document.getElementById('alternativeMove');
  const status = document.getElementById('alternativeStatus');
  const button = document.getElementById('checkAlternative');
  const move = input.value.trim();
  if (!move) {
    status.textContent = 'Enter an alternative move first.';
    return;
  }

  button.disabled = true;
  status.textContent = 'Queueing alternative check...';
  try {
    const res = await fetch(`/api/jobs/${selectedJobId}/alternatives`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mistakePly: selectedMistake.ply, move }),
    });
    const payload = await res.json();
    if (!res.ok) {
      status.textContent = payload.error ?? 'Failed to queue alternative check.';
      return;
    }
    input.value = '';
    status.textContent = `Queued ${payload.alternativeSan || payload.alternativeMove} for fishnet.`;
    await refreshSelectedJob();
  } finally {
    button.disabled = false;
  }
});

refreshJobs();
setInterval(refreshJobs, 5000);
setInterval(() => {
  const pending = Object.values(currentDetail?.alternativeReviews ?? {}).some((alt) => alt.status !== 'completed');
  if (pending) refreshSelectedJob();
}, 5000);
installViewerStyleObserver();
setInterval(() => {
  const host = document.getElementById('pgnViewer');
  if (host) forceViewerTheme(host);
}, 1000);

window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName?.toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || document.activeElement?.isContentEditable;
  if (typing) return;
  if (!lpv) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    scheduleSidebarSync();
  }
});

window.addEventListener('keyup', (e) => {
  const tag = document.activeElement?.tagName?.toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || document.activeElement?.isContentEditable;
  if (typing) return;
  if (!lpv) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    scheduleSidebarSync();
  }
});
