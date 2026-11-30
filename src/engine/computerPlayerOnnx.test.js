import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import {
  computerPlayerOnnxMove,
  encodeBoard,
  squareToIndex,
} from './computerPlayerOnnx.js';

/**
 * Helper to build a fake ONNX InferenceSession with controlled logits.
 */
function createMockSession(configureLogits) {
  const calls = [];
  return {
    calls,
    async run(feeds) {
      calls.push(feeds);
      const logits = new Float32Array(4096).fill(-10.0);
      if (configureLogits) configureLogits(logits);
      return {
        move_logits: { data: logits },
      };
    },
  };
}

describe('squareToIndex', () => {
  it('maps board corners to row-major 0-63 indices (a8 = 0, h1 = 63)', () => {
    assert.equal(squareToIndex('a8'), 0);
    assert.equal(squareToIndex('h8'), 7);
    assert.equal(squareToIndex('a1'), 56);
    assert.equal(squareToIndex('h1'), 63);
    assert.equal(squareToIndex('e2'), 52); // rank 2 -> row 6, file 'e' -> col 4 => 6*8 + 4
    assert.equal(squareToIndex('e4'), 36); // rank 4 -> row 4, file 'e' -> col 4 => 4*8 + 4
  });
});

describe('encodeBoard', () => {
  it('encodes the starting position into a (1, 12, 8, 8) tensor with 32 active pieces', () => {
    const chess = new Chess();
    const tensor = encodeBoard(chess);

    assert.deepEqual(tensor.dims, [1, 12, 8, 8]);
    assert.equal(tensor.type, 'float32');
    assert.equal(tensor.data.length, 768);

    const activeCount = tensor.data.reduce((sum, v) => sum + v, 0);
    assert.equal(activeCount, 32);

    // Channel 0 = White pawns; rank 2 is row 6 (indices 48..55)
    assert.equal(tensor.data[0 * 64 + 6 * 8 + 4], 1.0); // White pawn on e2
    // Channel 11 = Black king; e8 is row 0, col 4
    assert.equal(tensor.data[11 * 64 + 0 * 8 + 4], 1.0); // Black king on e8
  });
});

describe('computerPlayerOnnxMove', () => {
  it('returns null on checkmate or stalemate without running inference', async () => {
    const checkmateFen = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    const mockSession = createMockSession();

    const move = await computerPlayerOnnxMove(checkmateFen, mockSession);

    assert.equal(move, null);
    assert.equal(mockSession.calls.length, 0);
  });

  it('returns the sole legal move immediately without running inference', async () => {
    // White king on h1, Black rook on a2 cuts off rank 2 -> only legal move is Kg1
    const singleMoveFen = '6k1/8/8/8/8/8/r7/7K w - - 0 1';
    const mockSession = createMockSession();

    const move = await computerPlayerOnnxMove(singleMoveFen, mockSession);

    assert.equal(move.from, 'h1');
    assert.equal(move.to, 'g1');
    assert.equal(mockSession.calls.length, 0);
  });

  it('picks the highest-scoring legal move from model logits', async () => {
    const startFen = new Chess().fen();
    const e2e4Index = squareToIndex('e2') * 64 + squareToIndex('e4');

    const mockSession = createMockSession((logits) => {
      logits[e2e4Index] = 5.5; // Boost e2 -> e4
    });

    const move = await computerPlayerOnnxMove(startFen, mockSession);

    assert.equal(move.from, 'e2');
    assert.equal(move.to, 'e4');
    assert.equal(mockSession.calls.length, 1);
    assert.deepEqual(mockSession.calls[0].board.dims, [1, 12, 8, 8]);
  });

  it('masks out illegal moves even if their raw logit is much higher', async () => {
    const startFen = new Chess().fen();
    const illegalIndex = squareToIndex('e1') * 64 + squareToIndex('e8'); // Illegal king teleport
    const legalNf3Index = squareToIndex('g1') * 64 + squareToIndex('f3');

    const mockSession = createMockSession((logits) => {
      logits[illegalIndex] = 999.0; // Huge score on an illegal move
      logits[legalNf3Index] = 2.0;   // Highest among legal moves
    });

    const move = await computerPlayerOnnxMove(startFen, mockSession);

    assert.equal(move.from, 'g1');
    assert.equal(move.to, 'f3');
  });
});
