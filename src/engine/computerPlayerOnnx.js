import * as ort from 'onnxruntime-web';
import { Chess } from 'chess.js';

// Point ONNX Runtime to its WASM binaries so Vite doesn't misroute them in a worker
ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

let session = null;

// Channel mapping matching your PyTorch model (0-5 White, 6-11 Black)
const PIECE_TO_CHANNEL = {
  w: { p: 0, n: 1, b: 2, r: 3, q: 4, k: 5 },
  b: { p: 6, n: 7, b: 8, r: 9, q: 10, k: 11 },
};

/**
 * Lazily loads and caches the ONNX InferenceSession once per worker lifecycle.
 */
async function getSession() {
  if (!session) {
    const modelUrl = `${import.meta.env.BASE_URL}models/lichess_20k.onnx`;
    session = await ort.InferenceSession.create(modelUrl, {
      executionProviders: ['wasm'],
    });
  }
  return session;
}

/**
 * Converts a chess.js instance into a flat Float32Array of shape (1, 12, 8, 8).
 */
function encodeBoard(chess) {
  const data = new Float32Array(1 * 12 * 8 * 8);
  const board = chess.board();

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const piece = board[row][col];
      if (piece) {
        const channel = PIECE_TO_CHANNEL[piece.color][piece.type];
        const index = channel * 64 + row * 8 + col;
        data[index] = 1.0;
      }
    }
  }

  return new ort.Tensor('float32', data, [1, 12, 8, 8]);
}

/**
 * Converts algebraic square notation (e.g., "e2") to a 0-63 index
 * matching row-major board order (a8 = 0, h1 = 63).
 */
function squareToIndex(square) {
  const file = square.charCodeAt(0) - 97;
  const rank = 8 - parseInt(square[1], 10);
  return rank * 8 + file;
}

/**
 * Runs ONNX inference, masks out illegal moves, and picks the highest-scoring legal move.
 */
async function computerPlayerOnnxMove(fen, sessionOverride = null) {
  const chess = new Chess(fen);
  const legalMoves = chess.moves({ verbose: true });

  if (legalMoves.length === 0) return null;
  if (legalMoves.length === 1) return legalMoves[0];

  // Use sessionOverride when passed in tests
  const inferenceSession = sessionOverride ?? (await getSession());
  const boardTensor = encodeBoard(chess);

  const results = await inferenceSession.run({ board: boardTensor });
  const logits = results.move_logits.data;

  let bestMove = legalMoves[0];
  let bestScore = -Infinity;

  for (const move of legalMoves) {
    const fromIdx = squareToIndex(move.from);
    const toIdx = squareToIndex(move.to);
    const moveIndex = fromIdx * 64 + toIdx;

    const score = logits[moveIndex];
    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }
  }

  return bestMove;
}

export { encodeBoard, squareToIndex, computerPlayerOnnxMove };