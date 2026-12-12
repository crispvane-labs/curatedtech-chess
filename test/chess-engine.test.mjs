import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_FEN,
  applyMove,
  parseFen,
  positionKey,
  toFen
} from '../src/chess-engine.js';

test('FEN round-trip preserves initial position', () => {
  assert.equal(toFen(parseFen(INITIAL_FEN)), INITIAL_FEN);
});

test('Opening moves produce expected SAN and FEN turn alternation', () => {
  let fen = INITIAL_FEN;
  let counts = { [positionKey(fen)]: 1 };

  const m1 = applyMove(fen, { from: 'e2', to: 'e4' }, counts);
  assert.equal(m1.ok, true);
  assert.equal(m1.san, 'e4');
  assert.equal(m1.turn, 'b');
  fen = m1.fen;
  counts = m1.positionCounts;

  const m2 = applyMove(fen, { from: 'e7', to: 'e5' }, counts);
  assert.equal(m2.ok, true);
  assert.equal(m2.san, 'e5');
  assert.equal(m2.turn, 'w');
  fen = m2.fen;
  counts = m2.positionCounts;

  const m3 = applyMove(fen, { from: 'g1', to: 'f3' }, counts);
  assert.equal(m3.ok, true);
  assert.equal(m3.san, 'Nf3');
  assert.equal(m3.outcome.status, 'ongoing');
});

test('Rejects illegal moves, wrong color, invalid squares, and pinned piece exposure', () => {
  assert.equal(applyMove(INITIAL_FEN, { from: 'e7', to: 'e5' }).ok, false);
  assert.equal(applyMove(INITIAL_FEN, { from: 'e2', to: 'e5' }).ok, false);
  assert.equal(applyMove(INITIAL_FEN, { from: 'z9', to: 'e4' }).ok, false);

  // White rook on e2 is pinned to White king on e1 by Black rook on e8
  const pinnedFen = '4r2k/8/8/8/8/8/4R3/4K3 w - - 0 1';
  assert.equal(applyMove(pinnedFen, { from: 'e2', to: 'd2' }).ok, false);
  assert.equal(applyMove(pinnedFen, { from: 'e2', to: 'e5' }).ok, true);
});

test('Supports en passant capture and pawn promotion', () => {
  // En passant: Black just played d7-d5, White pawn on e5 captures d6
  const epFen = 'rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3';
  const ep = applyMove(epFen, { from: 'e5', to: 'd6' });
  assert.equal(ep.ok, true);
  assert.equal(ep.san, 'exd6');
  // Captured d5 pawn must be gone
  assert.equal(parseFen(ep.fen).board[3 * 8 + 3], null);

  // Pawn promotion to Queen
  const promoFen = '7k/4P3/8/8/8/8/8/4K3 w - - 0 1';
  assert.equal(applyMove(promoFen, { from: 'e7', to: 'e8' }).ok, false); // promotion required
  const promo = applyMove(promoFen, { from: 'e7', to: 'e8', promotion: 'q' });
  assert.equal(promo.ok, true);
  assert.equal(promo.san, 'e8=Q+');
  assert.equal(promo.inCheck, true);
});

test('Supports kingside/queenside castling and blocks castling through check', () => {
  const castleFen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
  const ks = applyMove(castleFen, { from: 'e1', to: 'g1' });
  assert.equal(ks.ok, true);
  assert.equal(ks.san, 'O-O');
  const qs = applyMove(castleFen, { from: 'e1', to: 'c1' });
  assert.equal(qs.ok, true);
  assert.equal(qs.san, 'O-O-O');

  // Black rook on f8 attacks f1, so White cannot castle kingside through f1
  const blockedCastleFen = '4kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1';
  assert.equal(applyMove(blockedCastleFen, { from: 'e1', to: 'g1' }).ok, false);
  assert.equal(applyMove(blockedCastleFen, { from: 'e1', to: 'c1' }).ok, true);
});

test('Detects Checkmate (Fool\'s Mate)', () => {
  let fen = INITIAL_FEN;
  let counts = { [positionKey(fen)]: 1 };
  for (const mv of [
    { from: 'f2', to: 'f3' },
    { from: 'e7', to: 'e5' },
    { from: 'g2', to: 'g4' }
  ]) {
    const r = applyMove(fen, mv, counts);
    assert.equal(r.ok, true);
    fen = r.fen;
    counts = r.positionCounts;
  }
  const mate = applyMove(fen, { from: 'd8', to: 'h4' }, counts);
  assert.equal(mate.ok, true);
  assert.equal(mate.san, 'Qh4#');
  assert.equal(mate.outcome.status, 'checkmate');
  assert.equal(mate.outcome.winner, 'b');
});

test('Detects Stalemate, Insufficient Material, 50-Move Rule, and Threefold Repetition', () => {
  // Stalemate: White plays Qc6 leaving Black king on a8 with no legal moves and not in check
  const stalemateFen = 'k7/8/1K6/8/8/8/8/2Q5 w - - 0 1';
  const sm = applyMove(stalemateFen, { from: 'c1', to: 'c7' });
  assert.equal(sm.ok, true);
  assert.equal(sm.outcome.status, 'draw');
  assert.equal(sm.outcome.reason, 'stalemate');

  // Insufficient material: White king captures last Black pawn leaving K vs K
  const insuffFen = '7k/8/8/8/8/8/4p3/4K3 w - - 0 1';
  const ins = applyMove(insuffFen, { from: 'e1', to: 'e2' });
  assert.equal(ins.ok, true);
  assert.equal(ins.outcome.status, 'draw');
  assert.equal(ins.outcome.reason, 'insufficient_material');

  // 50-move rule (halfmove clock reaches 100)
  const fiftyFen = '4k3/8/8/8/8/8/8/4K2R w - - 99 60';
  const fifty = applyMove(fiftyFen, { from: 'h1', to: 'h2' });
  assert.equal(fifty.ok, true);
  assert.equal(fifty.outcome.status, 'draw');
  assert.equal(fifty.outcome.reason, 'fifty_move_rule');

  // Threefold repetition via Nf3 Nf6 Ng1 Ng8 x2
  let fen = INITIAL_FEN;
  let counts = { [positionKey(fen)]: 1 };
  const cycle = [
    { from: 'g1', to: 'f3' },
    { from: 'g8', to: 'f6' },
    { from: 'f3', to: 'g1' },
    { from: 'f6', to: 'g8' }
  ];
  let last = null;
  for (let rep = 0; rep < 2; rep++) {
    for (const mv of cycle) {
      last = applyMove(fen, mv, counts);
      assert.equal(last.ok, true);
      fen = last.fen;
      counts = last.positionCounts;
    }
  }
  assert.equal(last.outcome.status, 'draw');
  assert.equal(last.outcome.reason, 'threefold_repetition');
});
