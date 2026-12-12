/**
 * Zero-dependency authoritative FIDE chess rules engine for Cloudflare Workers.
 * Handles FEN parsing/serialization, full legal move generation (including castling,
 * en passant, promotions, pins), SAN formatting, and FIDE termination detection
 * (checkmate, stalemate, insufficient material, 50-move rule, threefold repetition).
 */

export const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const FILES = 'abcdefgh';
const PROMOTION_TYPES = new Set(['q', 'r', 'b', 'n']);

const KNIGHT_OFFSETS = [
  [-2, -1], [-2, 1], [-1, -2], [-1, 2],
  [1, -2], [1, 2], [2, -1], [2, 1]
];

const KING_OFFSETS = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1],           [0, 1],
  [1, -1],  [1, 0],  [1, 1]
];

const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const QUEEN_DIRS = [...BISHOP_DIRS, ...ROOK_DIRS];

export function squareToIndex(sq) {
  if (typeof sq !== 'string' || sq.length !== 2) return -1;
  const col = FILES.indexOf(sq[0]);
  const rank = Number(sq[1]);
  if (col < 0 || !Number.isInteger(rank) || rank < 1 || rank > 8) return -1;
  const row = 8 - rank;
  return row * 8 + col;
}

export function indexToSquare(idx) {
  const row = Math.floor(idx / 8);
  const col = idx % 8;
  return `${FILES[col]}${8 - row}`;
}

function inBounds(row, col) {
  return row >= 0 && row < 8 && col >= 0 && col < 8;
}

function oppositeColor(color) {
  return color === 'w' ? 'b' : 'w';
}

export function parseFen(fen) {
  if (typeof fen !== 'string') throw new Error('FEN must be a string');
  const parts = fen.trim().split(/\s+/);
  if (parts.length !== 6) throw new Error('Invalid FEN: expected 6 fields');

  const [placement, turn, castling, ep, halfmoveStr, fullmoveStr] = parts;
  const ranks = placement.split('/');
  if (ranks.length !== 8) throw new Error('Invalid FEN: expected 8 ranks');

  const board = new Array(64).fill(null);
  for (let row = 0; row < 8; row++) {
    let col = 0;
    for (const ch of ranks[row]) {
      if (ch >= '1' && ch <= '8') {
        col += Number(ch);
      } else {
        const lower = ch.toLowerCase();
        if (!'pnbrqk'.includes(lower)) throw new Error(`Invalid FEN piece: ${ch}`);
        if (col >= 8) throw new Error('Invalid FEN: rank overflow');
        board[row * 8 + col] = {
          color: ch === lower ? 'b' : 'w',
          type: lower
        };
        col += 1;
      }
    }
    if (col !== 8) throw new Error('Invalid FEN: incomplete rank');
  }

  if (turn !== 'w' && turn !== 'b') throw new Error('Invalid FEN turn');
  const epIndex = ep === '-' ? -1 : squareToIndex(ep);
  if (ep !== '-' && epIndex === -1) throw new Error('Invalid FEN en passant square');

  const halfmove = Number(halfmoveStr);
  const fullmove = Number(fullmoveStr);
  if (!Number.isInteger(halfmove) || halfmove < 0 || !Number.isInteger(fullmove) || fullmove < 1) {
    throw new Error('Invalid FEN move counters');
  }

  return {
    board,
    turn,
    castling: castling === '-' ? '' : castling,
    epIndex,
    halfmove,
    fullmove
  };
}

export function toFen(state) {
  const rows = [];
  for (let row = 0; row < 8; row++) {
    let line = '';
    let empty = 0;
    for (let col = 0; col < 8; col++) {
      const piece = state.board[row * 8 + col];
      if (!piece) {
        empty += 1;
      } else {
        if (empty > 0) {
          line += String(empty);
          empty = 0;
        }
        line += piece.color === 'w' ? piece.type.toUpperCase() : piece.type;
      }
    }
    if (empty > 0) line += String(empty);
    rows.push(line);
  }
  const castling = state.castling || '-';
  const ep = state.epIndex >= 0 ? indexToSquare(state.epIndex) : '-';
  return `${rows.join('/')} ${state.turn} ${castling} ${ep} ${state.halfmove} ${state.fullmove}`;
}

/**
 * Canonical 4-field position key used for FIDE threefold repetition tracking.
 */
export function positionKey(fen) {
  return fen.trim().split(/\s+/).slice(0, 4).join(' ');
}

function findKing(board, color) {
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (p && p.color === color && p.type === 'k') return i;
  }
  return -1;
}

export function isSquareAttacked(board, sqIndex, byColor) {
  const row = Math.floor(sqIndex / 8);
  const col = sqIndex % 8;

  // Pawn attacks: a white pawn attacks from row+1, a black pawn attacks from row-1.
  const pawnRow = byColor === 'w' ? row + 1 : row - 1;
  for (const dc of [-1, 1]) {
    const pc = col + dc;
    if (inBounds(pawnRow, pc)) {
      const p = board[pawnRow * 8 + pc];
      if (p && p.color === byColor && p.type === 'p') return true;
    }
  }

  // Knight attacks
  for (const [dr, dc] of KNIGHT_OFFSETS) {
    const nr = row + dr;
    const nc = col + dc;
    if (inBounds(nr, nc)) {
      const p = board[nr * 8 + nc];
      if (p && p.color === byColor && p.type === 'n') return true;
    }
  }

  // King attacks
  for (const [dr, dc] of KING_OFFSETS) {
    const kr = row + dr;
    const kc = col + dc;
    if (inBounds(kr, kc)) {
      const p = board[kr * 8 + kc];
      if (p && p.color === byColor && p.type === 'k') return true;
    }
  }

  // Diagonal rays (bishop / queen)
  for (const [dr, dc] of BISHOP_DIRS) {
    let r = row + dr;
    let c = col + dc;
    while (inBounds(r, c)) {
      const p = board[r * 8 + c];
      if (p) {
        if (p.color === byColor && (p.type === 'b' || p.type === 'q')) return true;
        break;
      }
      r += dr;
      c += dc;
    }
  }

  // Orthogonal rays (rook / queen)
  for (const [dr, dc] of ROOK_DIRS) {
    let r = row + dr;
    let c = col + dc;
    while (inBounds(r, c)) {
      const p = board[r * 8 + c];
      if (p) {
        if (p.color === byColor && (p.type === 'r' || p.type === 'q')) return true;
        break;
      }
      r += dr;
      c += dc;
    }
  }

  return false;
}

export function isKingInCheck(board, color) {
  const kingSq = findKing(board, color);
  if (kingSq === -1) return false;
  return isSquareAttacked(board, kingSq, oppositeColor(color));
}

function executeMoveOnState(state, move) {
  const board = state.board.slice();
  const piece = board[move.from];
  const target = board[move.to];
  const color = piece.color;
  const opp = oppositeColor(color);

  let isCapture = Boolean(target);
  let nextEp = -1;

  // Move piece
  board[move.from] = null;
  board[move.to] = move.promotion
    ? { color, type: move.promotion }
    : piece;

  // En passant capture removes the passed pawn
  if (move.isEnPassant) {
    const capRow = color === 'w' ? Math.floor(move.to / 8) + 1 : Math.floor(move.to / 8) - 1;
    const capCol = move.to % 8;
    board[capRow * 8 + capCol] = null;
    isCapture = true;
  }

  // Castling moves the rook
  if (move.castle === 'K') {
    const homeRow = color === 'w' ? 7 : 0;
    board[homeRow * 8 + 7] = null;
    board[homeRow * 8 + 5] = { color, type: 'r' };
  } else if (move.castle === 'Q') {
    const homeRow = color === 'w' ? 7 : 0;
    board[homeRow * 8 + 0] = null;
    board[homeRow * 8 + 3] = { color, type: 'r' };
  }

  // Double pawn push sets en passant target square
  if (piece.type === 'p' && Math.abs(move.to - move.from) === 16) {
    nextEp = (move.from + move.to) / 2;
  }

  // Update castling rights
  let castling = state.castling;
  if (piece.type === 'k') {
    castling = color === 'w'
      ? castling.replace(/[KQ]/g, '')
      : castling.replace(/[kq]/g, '');
  }
  const rookCornerMap = {
    63: 'K', // h1
    56: 'Q', // a1
    7: 'k',  // h8
    0: 'q'   // a8
  };
  if (rookCornerMap[move.from]) castling = castling.replace(rookCornerMap[move.from], '');
  if (rookCornerMap[move.to]) castling = castling.replace(rookCornerMap[move.to], '');

  const halfmove = (piece.type === 'p' || isCapture) ? 0 : state.halfmove + 1;
  const fullmove = color === 'b' ? state.fullmove + 1 : state.fullmove;

  return {
    board,
    turn: opp,
    castling,
    epIndex: nextEp,
    halfmove,
    fullmove
  };
}

function generatePseudoLegalMoves(state) {
  const moves = [];
  const { board, turn, castling, epIndex } = state;
  const opp = oppositeColor(turn);

  for (let from = 0; from < 64; from++) {
    const piece = board[from];
    if (!piece || piece.color !== turn) continue;
    const row = Math.floor(from / 8);
    const col = from % 8;

    if (piece.type === 'p') {
      const dir = turn === 'w' ? -1 : 1;
      const startRow = turn === 'w' ? 6 : 1;
      const promoRow = turn === 'w' ? 0 : 7;

      const pushRow = row + dir;
      if (inBounds(pushRow, col) && !board[pushRow * 8 + col]) {
        const to = pushRow * 8 + col;
        if (pushRow === promoRow) {
          for (const promotion of PROMOTION_TYPES) {
            moves.push({ from, to, promotion, isCapture: false, isEnPassant: false, castle: null });
          }
        } else {
          moves.push({ from, to, promotion: null, isCapture: false, isEnPassant: false, castle: null });
          // Double push
          const doubleRow = row + dir * 2;
          if (row === startRow && !board[doubleRow * 8 + col]) {
            moves.push({
              from,
              to: doubleRow * 8 + col,
              promotion: null,
              isCapture: false,
              isEnPassant: false,
              castle: null
            });
          }
        }
      }

      // Captures & en passant
      for (const dc of [-1, 1]) {
        const nc = col + dc;
        if (!inBounds(pushRow, nc)) continue;
        const to = pushRow * 8 + nc;
        const target = board[to];
        if (target && target.color === opp) {
          if (pushRow === promoRow) {
            for (const promotion of PROMOTION_TYPES) {
              moves.push({ from, to, promotion, isCapture: true, isEnPassant: false, castle: null });
            }
          } else {
            moves.push({ from, to, promotion: null, isCapture: true, isEnPassant: false, castle: null });
          }
        } else if (to === epIndex) {
          moves.push({ from, to, promotion: null, isCapture: true, isEnPassant: true, castle: null });
        }
      }
      continue;
    }

    if (piece.type === 'n') {
      for (const [dr, dc] of KNIGHT_OFFSETS) {
        const nr = row + dr;
        const nc = col + dc;
        if (!inBounds(nr, nc)) continue;
        const to = nr * 8 + nc;
        const target = board[to];
        if (!target || target.color === opp) {
          moves.push({ from, to, promotion: null, isCapture: Boolean(target), isEnPassant: false, castle: null });
        }
      }
      continue;
    }

    if (piece.type === 'k') {
      for (const [dr, dc] of KING_OFFSETS) {
        const nr = row + dr;
        const nc = col + dc;
        if (!inBounds(nr, nc)) continue;
        const to = nr * 8 + nc;
        const target = board[to];
        if (!target || target.color === opp) {
          moves.push({ from, to, promotion: null, isCapture: Boolean(target), isEnPassant: false, castle: null });
        }
      }

      // Castling
      const homeRow = turn === 'w' ? 7 : 0;
      if (row === homeRow && col === 4 && !isSquareAttacked(board, from, opp)) {
        const kingSideFlag = turn === 'w' ? 'K' : 'k';
        const queenSideFlag = turn === 'w' ? 'Q' : 'q';

        if (
          castling.includes(kingSideFlag) &&
          !board[homeRow * 8 + 5] &&
          !board[homeRow * 8 + 6] &&
          board[homeRow * 8 + 7]?.color === turn &&
          board[homeRow * 8 + 7]?.type === 'r' &&
          !isSquareAttacked(board, homeRow * 8 + 5, opp) &&
          !isSquareAttacked(board, homeRow * 8 + 6, opp)
        ) {
          moves.push({
            from,
            to: homeRow * 8 + 6,
            promotion: null,
            isCapture: false,
            isEnPassant: false,
            castle: 'K'
          });
        }

        if (
          castling.includes(queenSideFlag) &&
          !board[homeRow * 8 + 3] &&
          !board[homeRow * 8 + 2] &&
          !board[homeRow * 8 + 1] &&
          board[homeRow * 8 + 0]?.color === turn &&
          board[homeRow * 8 + 0]?.type === 'r' &&
          !isSquareAttacked(board, homeRow * 8 + 3, opp) &&
          !isSquareAttacked(board, homeRow * 8 + 2, opp)
        ) {
          moves.push({
            from,
            to: homeRow * 8 + 2,
            promotion: null,
            isCapture: false,
            isEnPassant: false,
            castle: 'Q'
          });
        }
      }
      continue;
    }

    const dirs = piece.type === 'b' ? BISHOP_DIRS : piece.type === 'r' ? ROOK_DIRS : QUEEN_DIRS;
    for (const [dr, dc] of dirs) {
      let nr = row + dr;
      let nc = col + dc;
      while (inBounds(nr, nc)) {
        const to = nr * 8 + nc;
        const target = board[to];
        if (!target) {
          moves.push({ from, to, promotion: null, isCapture: false, isEnPassant: false, castle: null });
        } else {
          if (target.color === opp) {
            moves.push({ from, to, promotion: null, isCapture: true, isEnPassant: false, castle: null });
          }
          break;
        }
        nr += dr;
        nc += dc;
      }
    }
  }

  return moves;
}

export function generateLegalMoves(state) {
  const pseudo = generatePseudoLegalMoves(state);
  const legal = [];
  for (const move of pseudo) {
    const nextState = executeMoveOnState(state, move);
    if (!isKingInCheck(nextState.board, state.turn)) {
      legal.push(move);
    }
  }
  return legal;
}

export function isInsufficientMaterial(board) {
  const pieces = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (p && p.type !== 'k') {
      const row = Math.floor(i / 8);
      const col = i % 8;
      pieces.push({ ...p, squareColor: (row + col) % 2 });
    }
  }
  if (pieces.length === 0) return true; // K vs K
  if (pieces.length === 1 && (pieces[0].type === 'b' || pieces[0].type === 'n')) {
    return true; // K+B vs K or K+N vs K
  }
  if (
    pieces.length === 2 &&
    pieces[0].type === 'b' &&
    pieces[1].type === 'b' &&
    pieces[0].color !== pieces[1].color &&
    pieces[0].squareColor === pieces[1].squareColor
  ) {
    return true; // K+B vs K+B on same-colored squares
  }
  return false;
}

function formatSan(state, legalMoves, move, nextState, nextLegalCount, nextInCheck) {
  const suffix = nextInCheck ? (nextLegalCount === 0 ? '#' : '+') : '';

  if (move.castle === 'K') return `O-O${suffix}`;
  if (move.castle === 'Q') return `O-O-O${suffix}`;

  const piece = state.board[move.from];
  const fromSq = indexToSquare(move.from);
  const toSq = indexToSquare(move.to);

  if (piece.type === 'p') {
    const capturePrefix = move.isCapture ? `${fromSq[0]}x` : '';
    const promo = move.promotion ? `=${move.promotion.toUpperCase()}` : '';
    return `${capturePrefix}${toSq}${promo}${suffix}`;
  }

  const pieceLetter = piece.type.toUpperCase();
  const ambiguous = legalMoves.filter(
    (m) =>
      m.from !== move.from &&
      m.to === move.to &&
      state.board[m.from]?.type === piece.type
  );

  let disambig = '';
  if (ambiguous.length > 0) {
    const sameFile = ambiguous.some((m) => indexToSquare(m.from)[0] === fromSq[0]);
    const sameRank = ambiguous.some((m) => indexToSquare(m.from)[1] === fromSq[1]);
    if (!sameFile) {
      disambig = fromSq[0];
    } else if (!sameRank) {
      disambig = fromSq[1];
    } else {
      disambig = fromSq;
    }
  }

  const capture = move.isCapture ? 'x' : '';
  return `${pieceLetter}${disambig}${capture}${toSq}${suffix}`;
}

/**
 * Validates and applies a move to a FEN string.
 * @param {string} fen - Current FEN position.
 * @param {{ from: string, to: string, promotion?: string | null }} input
 * @param {Record<string, number>} [positionCounts] - Prior 4-field position counts in the current match.
 */
export function applyMove(fen, input, positionCounts = {}) {
  const fromIdx = squareToIndex(input?.from);
  const toIdx = squareToIndex(input?.to);
  const requestedPromo = input?.promotion ? String(input.promotion).toLowerCase() : null;

  if (fromIdx === -1 || toIdx === -1) {
    return { ok: false, error: 'Invalid square coordinates' };
  }
  if (requestedPromo && !PROMOTION_TYPES.has(requestedPromo)) {
    return { ok: false, error: 'Invalid promotion piece' };
  }

  const state = parseFen(fen);
  const legalMoves = generateLegalMoves(state);
  const matched = legalMoves.find(
    (m) => m.from === fromIdx && m.to === toIdx && m.promotion === requestedPromo
  );

  if (!matched) {
    return { ok: false, error: 'Illegal chess move' };
  }

  const nextState = executeMoveOnState(state, matched);
  const nextFen = toFen(nextState);
  const nextLegalMoves = generateLegalMoves(nextState);
  const nextInCheck = isKingInCheck(nextState.board, nextState.turn);
  const san = formatSan(state, legalMoves, matched, nextState, nextLegalMoves.length, nextInCheck);

  const nextPosKey = positionKey(nextFen);
  const nextCounts = { ...positionCounts, [nextPosKey]: (positionCounts[nextPosKey] || 0) + 1 };

  let outcome = { status: 'ongoing', reason: null, winner: null };
  if (nextLegalMoves.length === 0) {
    if (nextInCheck) {
      outcome = { status: 'checkmate', reason: 'checkmate', winner: state.turn };
    } else {
      outcome = { status: 'draw', reason: 'stalemate', winner: null };
    }
  } else if (isInsufficientMaterial(nextState.board)) {
    outcome = { status: 'draw', reason: 'insufficient_material', winner: null };
  } else if (nextState.halfmove >= 100) {
    outcome = { status: 'draw', reason: 'fifty_move_rule', winner: null };
  } else if (nextCounts[nextPosKey] >= 3) {
    outcome = { status: 'draw', reason: 'threefold_repetition', winner: null };
  }

  return {
    ok: true,
    fen: nextFen,
    san,
    turn: nextState.turn,
    inCheck: nextInCheck,
    outcome,
    positionCounts: nextCounts
  };
}
