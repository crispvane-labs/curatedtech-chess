/**
 * Self-contained browser widget source served at GET /assets/chess-widget.js.
 * Zero external runtime dependencies, Shadow DOM style isolation, WCAG 2.2 AA
 * keyboard & screen-reader accessibility, translate="no" boundary, and
 * Blogger-consistent system sans-serif typography with Light/Dark mode support.
 */

export const CHESS_WIDGET_JS = String.raw`(function () {
  'use strict';

  const ROOT_ID = 'curatedtech-chess-root';
  const FILES = 'abcdefgh';
  const PIECE_GLYPHS = {
    P: '\u2659', N: '\u2658', B: '\u2657', R: '\u2656', Q: '\u2655', K: '\u2654',
    p: '\u265F', n: '\u265E', b: '\u265D', r: '\u265C', q: '\u265B', k: '\u265A'
  };
  const PIECE_NAMES = {
    P: 'White Pawn', N: 'White Knight', B: 'White Bishop', R: 'White Rook', Q: 'White Queen', K: 'White King',
    p: 'Black Pawn', n: 'Black Knight', b: 'Black Bishop', r: 'Black Rook', q: 'Black Queen', k: 'Black King'
  };

  function parseBoardFromFen(fen) {
    const placement = String(fen || '').split(' ')[0] || '';
    const ranks = placement.split('/');
    const squares = new Array(64).fill(null);
    if (ranks.length !== 8) return squares;
    for (let r = 0; r < 8; r++) {
      let c = 0;
      for (const ch of ranks[r]) {
        if (ch >= '1' && ch <= '8') {
          c += Number(ch);
        } else {
          squares[r * 8 + c] = ch;
          c += 1;
        }
      }
    }
    return squares;
  }

  function idxToSq(idx) {
    return FILES[idx % 8] + String(8 - Math.floor(idx / 8));
  }

  function isPieceColor(piece, side) {
    if (!piece) return false;
    return side === 'w' ? piece === piece.toUpperCase() : piece === piece.toLowerCase();
  }

  function formatMoves(moves) {
    if (!Array.isArray(moves) || moves.length === 0) return 'No moves yet — waiting for 1. ?';
    const pairs = [];
    for (let i = 0; i < moves.length; i += 2) {
      const n = Math.floor(i / 2) + 1;
      const w = moves[i];
      const b = moves[i + 1] ? ' ' + moves[i + 1] : '';
      pairs.push(n + '. ' + w + b);
    }
    return pairs.join('  ');
  }

  const STYLES = [
    ':host { display: block; margin: 24px 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1f2937; }',
    '.shell { max-width: 540px; margin: 0 auto; border: 1px solid #cbd5e1; border-radius: 14px; padding: clamp(14px, 2.5vw, 22px); background: #ffffff; box-shadow: 0 4px 18px rgba(15, 23, 42, 0.06); }',
    '.header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; }',
    '.turn-badge { font-size: clamp(14px, 0.85rem + 0.2vw, 16px); font-weight: 700; color: #0f172a; }',
    '.owner-pill { font-size: 12px; font-weight: 700; padding: 3px 10px; border-radius: 999px; background: #0f172a; color: #ffffff; }',
    '.status { font-size: clamp(13.5px, 0.82rem + 0.15vw, 15px); line-height: 1.5; padding: 10px 12px; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0; margin-bottom: 14px; color: #334155; }',
    '.status.error { background: #fef2f2; border-color: #fecaca; color: #991b1b; }',
    '.status.ok { background: #f0fdf4; border-color: #bbf7d0; color: #166534; }',
    '.board { display: grid; grid-template-columns: repeat(8, 1fr); width: 100%; aspect-ratio: 1 / 1; border: 2px solid #334155; border-radius: 6px; overflow: hidden; user-select: none; }',
    '.sq { position: relative; display: flex; align-items: center; justify-content: center; border: none; padding: 0; margin: 0; min-width: 32px; min-height: 32px; font-size: clamp(22px, 5.5vw, 38px); line-height: 1; cursor: pointer; background: #f1f5f9; color: #0f172a; }',
    '.sq.dark { background: #94a3b8; color: #0f172a; }',
    '.sq.selected { outline: 3px solid #2563eb; outline-offset: -3px; background: #bfdbfe; }',
    '.sq.staged { outline: 3px solid #16a34a; outline-offset: -3px; background: #bbf7d0; }',
    '.sq:focus-visible { outline: 3px solid #f59e0b; outline-offset: -3px; z-index: 2; }',
    '.coord { position: absolute; font-size: 10px; font-weight: 700; opacity: 0.7; pointer-events: none; }',
    '.coord.rank { top: 2px; left: 3px; }',
    '.coord.file { bottom: 2px; right: 3px; }',
    '.moves { margin-top: 14px; padding: 10px 12px; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; line-height: 1.6; max-height: 96px; overflow-y: auto; color: #334155; }',
    '.panel { margin-top: 14px; display: flex; flex-direction: column; gap: 10px; }',
    '.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }',
    'label { font-size: 14px; font-weight: 600; color: #0f172a; }',
    'input[type="email"], select { width: 100%; box-sizing: border-box; padding: 10px 12px; font-size: 15px; border: 1px solid #cbd5e1; border-radius: 8px; background: #ffffff; color: #0f172a; }',
    'button.primary { padding: 11px 16px; border: none; border-radius: 8px; background: #0f172a; color: #ffffff; font-size: 15px; font-weight: 600; cursor: pointer; min-height: 44px; }',
    'button.primary:disabled { opacity: 0.45; cursor: not-allowed; }',
    'button.secondary { padding: 9px 14px; border: 1px solid #cbd5e1; border-radius: 8px; background: #ffffff; color: #0f172a; font-size: 14px; font-weight: 600; cursor: pointer; min-height: 40px; }',
    'button.danger { padding: 9px 14px; border: 1px solid #dc2626; border-radius: 8px; background: #ffffff; color: #b91c1c; font-size: 14px; font-weight: 600; cursor: pointer; min-height: 40px; }',
    '.hint { font-size: 13px; color: #475569; line-height: 1.5; margin: 0; }',
    '.footer { margin-top: 14px; padding-top: 10px; border-top: 1px solid #e2e8f0; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; align-items: center; font-size: 13px; color: #64748b; }',
    '.link-btn { background: none; border: none; padding: 4px 0; color: #475569; text-decoration: underline; cursor: pointer; font-size: 13px; }',
    '@media (prefers-color-scheme: dark) {',
    '  :host { color: #e2e8f0; }',
    '  .shell { background: #0f172a; border-color: #334155; }',
    '  .turn-badge, label { color: #f8fafc; }',
    '  .owner-pill { background: #f8fafc; color: #0f172a; }',
    '  .status, .moves { background: #1e293b; border-color: #334155; color: #e2e8f0; }',
    '  .status.error { background: #450a0a; border-color: #991b1b; color: #fecaca; }',
    '  .status.ok { background: #052e16; border-color: #166534; color: #bbf7d0; }',
    '  .board { border-color: #64748b; }',
    '  .sq { background: #cbd5e1; color: #0f172a; }',
    '  .sq.dark { background: #64748b; color: #0f172a; }',
    '  input[type="email"], select { background: #1e293b; border-color: #475569; color: #f8fafc; }',
    '  button.primary { background: #f8fafc; color: #0f172a; }',
    '  button.secondary { background: #1e293b; border-color: #475569; color: #f8fafc; }',
    '  button.danger { background: #1e293b; border-color: #f87171; color: #fca5a5; }',
    '  .hint, .footer, .link-btn { color: #94a3b8; }',
    '  .footer { border-top-color: #334155; }',
    '}'
  ].join('\n');

  function mountWidget(rootEl) {
    rootEl.setAttribute('translate', 'no');
    const apiBase = (rootEl.getAttribute('data-api-base') || '').replace(/\/$/, '');
    const turnstileSiteKey = rootEl.getAttribute('data-turnstile-sitekey') || '';
    const devTurnstileToken = rootEl.getAttribute('data-dev-turnstile-token') || '';

    const shadow = rootEl.shadowRoot || rootEl.attachShadow({ mode: 'open' });
    const styleEl = document.createElement('style');
    styleEl.textContent = STYLES;

    const shell = document.createElement('section');
    shell.className = 'shell';
    shell.setAttribute('aria-label', 'Ephemeral Correspondence Chessboard');

    const header = document.createElement('div');
    header.className = 'header';
    const turnBadge = document.createElement('div');
    turnBadge.className = 'turn-badge';
    const ownerPill = document.createElement('span');
    ownerPill.className = 'owner-pill';
    ownerPill.textContent = 'Owner Mode (Black)';
    ownerPill.hidden = true;
    header.append(turnBadge, ownerPill);

    const statusEl = document.createElement('div');
    statusEl.className = 'status';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');

    const boardEl = document.createElement('div');
    boardEl.className = 'board';
    boardEl.setAttribute('role', 'grid');
    boardEl.setAttribute('aria-label', '8 by 8 chess board');

    const movesEl = document.createElement('div');
    movesEl.className = 'moves';
    movesEl.setAttribute('aria-label', 'Current match move list');

    const panelEl = document.createElement('div');
    panelEl.className = 'panel';

    const footerEl = document.createElement('div');
    footerEl.className = 'footer';
    const footerNote = document.createElement('span');
    footerNote.textContent = 'Pure ephemerality: all moves & emails erase on reset.';
    const ownerLinkBtn = document.createElement('button');
    ownerLinkBtn.type = 'button';
    ownerLinkBtn.className = 'link-btn';
    ownerLinkBtn.textContent = 'Author? Request sign-in link';
    footerEl.append(footerNote, ownerLinkBtn);

    shell.append(header, statusEl, boardEl, movesEl, panelEl, footerEl);
    shadow.replaceChildren(styleEl, shell);

    let gameState = null;
    let selectedFrom = null;
    let stagedTo = null;
    let promotion = 'q';
    let emailValue = '';
    let turnstileToken = devTurnstileToken;
    let confirmConcede = false;
    let busy = false;
    let statusMessage = 'Loading live board…';
    let statusTone = '';

    function setStatus(msg, tone = '') {
      statusMessage = msg;
      statusTone = tone;
      statusEl.textContent = msg;
      statusEl.className = tone ? 'status ' + tone : 'status';
    }

    function needsPromotion(board, fromSq, toSq) {
      if (!fromSq || !toSq) return false;
      const fromCol = FILES.indexOf(fromSq[0]);
      const fromRow = 8 - Number(fromSq[1]);
      const piece = board[fromRow * 8 + fromCol];
      if (!piece) return false;
      if (piece === 'P' && toSq[1] === '8') return true;
      if (piece === 'p' && toSq[1] === '1') return true;
      return false;
    }

    function canInteractSide() {
      if (!gameState) return null;
      if (gameState.turn === 'w' && !gameState.isOwnerSession) return 'w';
      if (gameState.turn === 'b' && gameState.isOwnerSession) return 'b';
      return null;
    }

    function renderBoard() {
      boardEl.replaceChildren();
      if (!gameState) return;
      const board = parseBoardFromFen(gameState.fen);
      const activeSide = canInteractSide();

      for (let idx = 0; idx < 64; idx++) {
        const row = Math.floor(idx / 8);
        const col = idx % 8;
        const sq = idxToSq(idx);
        const piece = board[idx];

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sq' + ((row + col) % 2 === 1 ? ' dark' : '');
        if (sq === selectedFrom) btn.classList.add('selected');
        if (sq === stagedTo) btn.classList.add('staged');
        btn.dataset.sq = sq;
        btn.dataset.idx = String(idx);
        btn.setAttribute('aria-label', sq + ', ' + (piece ? PIECE_NAMES[piece] : 'empty square'));
        btn.textContent = piece ? PIECE_GLYPHS[piece] : '';

        if (col === 0) {
          const rSpan = document.createElement('span');
          rSpan.className = 'coord rank';
          rSpan.setAttribute('aria-hidden', 'true');
          rSpan.textContent = String(8 - row);
          btn.appendChild(rSpan);
        }
        if (row === 7) {
          const fSpan = document.createElement('span');
          fSpan.className = 'coord file';
          fSpan.setAttribute('aria-hidden', 'true');
          fSpan.textContent = FILES[col];
          btn.appendChild(fSpan);
        }

        btn.addEventListener('click', () => {
          if (busy || !activeSide) return;
          if (!selectedFrom) {
            if (isPieceColor(piece, activeSide)) {
              selectedFrom = sq;
              stagedTo = null;
              setStatus('Selected ' + sq + '. Choose a destination square.');
              renderAll();
            }
            return;
          }
          if (selectedFrom === sq) {
            selectedFrom = null;
            stagedTo = null;
            setStatus('Selection cleared.');
            renderAll();
            return;
          }
          if (isPieceColor(piece, activeSide)) {
            selectedFrom = sq;
            stagedTo = null;
            setStatus('Selected ' + sq + '. Choose a destination square.');
            renderAll();
            return;
          }
          stagedTo = sq;
          setStatus('Staged move: ' + selectedFrom + ' \u2192 ' + stagedTo + '. Confirm below to submit.');
          renderAll();
        });

        btn.addEventListener('keydown', (e) => {
          let nextIdx = null;
          if (e.key === 'ArrowRight') nextIdx = col < 7 ? idx + 1 : idx;
          else if (e.key === 'ArrowLeft') nextIdx = col > 0 ? idx - 1 : idx;
          else if (e.key === 'ArrowDown') nextIdx = row < 7 ? idx + 8 : idx;
          else if (e.key === 'ArrowUp') nextIdx = row > 0 ? idx - 8 : idx;
          if (nextIdx !== null) {
            e.preventDefault();
            const target = boardEl.querySelector('button[data-idx="' + nextIdx + '"]');
            if (target) target.focus();
          }
        });

        boardEl.appendChild(btn);
      }
    }

    function renderPanel() {
      panelEl.replaceChildren();
      if (!gameState) return;
      const board = parseBoardFromFen(gameState.fen);
      const showPromo = needsPromotion(board, selectedFrom, stagedTo);

      if (showPromo) {
        const promoLabel = document.createElement('label');
        promoLabel.textContent = 'Promote pawn to:';
        const promoSel = document.createElement('select');
        for (const [val, text] of [['q', 'Queen'], ['r', 'Rook'], ['b', 'Bishop'], ['n', 'Knight']]) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = text;
          if (val === promotion) opt.selected = true;
          promoSel.appendChild(opt);
        }
        promoSel.addEventListener('change', () => { promotion = promoSel.value; });
        panelEl.append(promoLabel, promoSel);
      }

      if (gameState.isOwnerSession) {
        if (gameState.turn === 'b') {
          const row = document.createElement('div');
          row.className = 'row';
          const submitBtn = document.createElement('button');
          submitBtn.type = 'button';
          submitBtn.className = 'primary';
          submitBtn.disabled = busy || !selectedFrom || !stagedTo;
          submitBtn.textContent = stagedTo
            ? 'Play Black Move (' + selectedFrom + ' \u2192 ' + stagedTo + ')'
            : 'Select a Black piece & destination';
          submitBtn.addEventListener('click', submitOwnerMove);
          row.appendChild(submitBtn);
          panelEl.appendChild(row);
        } else {
          const p = document.createElement('p');
          p.className = 'hint';
          p.textContent = 'It is currently the Visitors\' turn (White). You can still concede below if needed.';
          panelEl.appendChild(p);
        }

        const concedeRow = document.createElement('div');
        concedeRow.className = 'row';
        const concedeBtn = document.createElement('button');
        concedeBtn.type = 'button';
        concedeBtn.className = 'danger';
        concedeBtn.disabled = busy;
        concedeBtn.textContent = confirmConcede ? 'Confirm Concede & Erase All Data' : 'Concede Match';
        concedeBtn.addEventListener('click', () => {
          if (!confirmConcede) {
            confirmConcede = true;
            renderPanel();
            return;
          }
          submitConcede();
        });
        concedeRow.appendChild(concedeBtn);
        if (confirmConcede) {
          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'secondary';
          cancelBtn.textContent = 'Cancel';
          cancelBtn.addEventListener('click', () => {
            confirmConcede = false;
            renderPanel();
          });
          concedeRow.appendChild(cancelBtn);
        }
        panelEl.appendChild(concedeRow);
        return;
      }

      if (gameState.turn === 'w') {
        const emailLabel = document.createElement('label');
        emailLabel.setAttribute('for', 'chess-visitor-email');
        emailLabel.textContent = 'Your email (to be notified when the author replies):';

        const emailInput = document.createElement('input');
        emailInput.id = 'chess-visitor-email';
        emailInput.type = 'email';
        emailInput.required = true;
        emailInput.autocomplete = 'email';
        emailInput.placeholder = 'you@example.com';
        emailInput.value = emailValue;
        emailInput.addEventListener('input', () => {
          emailValue = emailInput.value;
          submitBtn.disabled = busy || !selectedFrom || !stagedTo || !emailValue.trim();
        });

        const privacyHint = document.createElement('p');
        privacyHint.className = 'hint';
        privacyHint.textContent = 'Your move commits immediately. You will receive a 1-click opt-in email to confirm reply alerts. All emails are permanently erased when the match ends.';

        const submitBtn = document.createElement('button');
        submitBtn.type = 'button';
        submitBtn.className = 'primary';
        submitBtn.disabled = busy || !selectedFrom || !stagedTo || !emailValue.trim();
        submitBtn.textContent = stagedTo
          ? 'Confirm White Move (' + selectedFrom + ' \u2192 ' + stagedTo + ')'
          : 'Select a White piece & destination';
        submitBtn.addEventListener('click', submitVisitorMove);

        panelEl.append(emailLabel, emailInput, privacyHint, submitBtn);

        if (turnstileSiteKey && window.turnstile && !devTurnstileToken) {
          const tsBox = document.createElement('div');
          panelEl.appendChild(tsBox);
          try {
            window.turnstile.render(tsBox, {
              sitekey: turnstileSiteKey,
              callback: (tok) => { turnstileToken = tok; }
            });
          } catch {}
        }
      } else {
        const waitMsg = document.createElement('p');
        waitMsg.className = 'hint';
        waitMsg.textContent = 'Waiting for the blog author to reply as Black. Check back soon (or opt in via the email from your move).';
        const refreshBtn = document.createElement('button');
        refreshBtn.type = 'button';
        refreshBtn.className = 'secondary';
        refreshBtn.textContent = 'Refresh Board';
        refreshBtn.addEventListener('click', () => loadState());
        panelEl.append(waitMsg, refreshBtn);
      }
    }

    function renderAll() {
      if (gameState) {
        const turnText = gameState.turn === 'w' ? 'Visitors\' turn (White)' : 'Author\'s turn (Black)';
        turnBadge.textContent = gameState.inCheck ? turnText + ' \u2014 Check!' : turnText;
        ownerPill.hidden = !gameState.isOwnerSession;
        movesEl.textContent = formatMoves(gameState.moves);
      }
      renderBoard();
      renderPanel();
    }

    async function loadState(preserveStatus = false) {
      try {
        const res = await fetch(apiBase + '/api/chess/state', { credentials: 'same-origin' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        gameState = await res.json();
        selectedFrom = null;
        stagedTo = null;
        confirmConcede = false;
        if (!preserveStatus) {
          setStatus(
            gameState.turn === 'w'
              ? 'Any human visitor can play White\'s next move.'
              : 'Waiting for the blog author to play Black\'s reply.'
          );
        }
        renderAll();
      } catch {
        setStatus('Unable to reach the chessboard server. Check your connection and retry.', 'error');
      }
    }

    async function submitVisitorMove() {
      if (busy || !selectedFrom || !stagedTo) return;
      busy = true;
      setStatus('Submitting White move…');
      renderPanel();
      try {
        const board = parseBoardFromFen(gameState.fen);
        const res = await fetch(apiBase + '/api/chess/move/visitor', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            from: selectedFrom,
            to: stagedTo,
            promotion: needsPromotion(board, selectedFrom, stagedTo) ? promotion : null,
            email: emailValue.trim(),
            turnstileToken: turnstileToken || devTurnstileToken
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (res.status === 409 && data.state) {
            gameState = data.state;
            selectedFrom = null;
            stagedTo = null;
          }
          setStatus(data.error || 'Could not submit move (HTTP ' + res.status + ').', 'error');
        } else {
          gameState = data.state;
          selectedFrom = null;
          stagedTo = null;
          emailValue = '';
          setStatus(
            data.reset
              ? 'Move ' + data.san + ' ended the match! Board reset to vanilla & all emails erased.'
              : 'Move ' + data.san + ' locked in! Check your inbox to confirm reply notifications.',
            'ok'
          );
        }
      } catch {
        setStatus('Network error while submitting move. Please check your connection and retry.', 'error');
      } finally {
        busy = false;
        renderAll();
      }
    }

    async function submitOwnerMove() {
      if (busy || !selectedFrom || !stagedTo) return;
      busy = true;
      setStatus('Submitting Black move…');
      renderPanel();
      try {
        const board = parseBoardFromFen(gameState.fen);
        const res = await fetch(apiBase + '/api/chess/move/owner', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            from: selectedFrom,
            to: stagedTo,
            promotion: needsPromotion(board, selectedFrom, stagedTo) ? promotion : null
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setStatus(data.error || 'Could not submit Owner move (HTTP ' + res.status + ').', 'error');
        } else {
          gameState = data.state;
          selectedFrom = null;
          stagedTo = null;
          setStatus(
            data.reset
              ? 'Move ' + data.san + ' concluded the match! Board reset to vanilla & all emails erased.'
              : 'Author played ' + data.san + '. Turn returned to Visitors (White).',
            'ok'
          );
        }
      } catch {
        setStatus('Network error while submitting Owner move.', 'error');
      } finally {
        busy = false;
        renderAll();
      }
    }

    async function submitConcede() {
      busy = true;
      setStatus('Conceding match and erasing all match data…');
      renderPanel();
      try {
        const res = await fetch(apiBase + '/api/chess/concede', {
          method: 'POST',
          credentials: 'same-origin'
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setStatus(data.error || 'Could not concede match.', 'error');
        } else {
          gameState = data.state;
          confirmConcede = false;
          setStatus('Match conceded. Board reset to vanilla and all email addresses permanently erased.', 'ok');
        }
      } catch {
        setStatus('Network error while conceding match.', 'error');
      } finally {
        busy = false;
        renderAll();
      }
    }

    ownerLinkBtn.addEventListener('click', async () => {
      try {
        const res = await fetch(apiBase + '/api/chess/owner-magic-link', {
          method: 'POST',
          credentials: 'same-origin'
        });
        const data = await res.json().catch(() => ({}));
        setStatus(data.message || data.error || 'Sign-in link request processed.', res.ok ? 'ok' : 'error');
      } catch {
        setStatus('Network error requesting sign-in link.', 'error');
      }
    });

    setStatus(statusMessage, statusTone);
    loadState();
  }

  function boot() {
    const root = document.getElementById(ROOT_ID);
    if (root) mountWidget(root);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
`;
