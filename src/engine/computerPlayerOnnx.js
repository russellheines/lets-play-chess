import * as ort from 'onnxruntime-web';
import { Chess } from 'chess.js';
import { PIECE_TO_CHANNEL, encodeBoard, squareToIndex } from './utils.js';

// Point ONNX Runtime to its WASM binaries so Vite doesn't misroute them in a worker
ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

let session = null;

/**
 * Lazily loads and caches the ONNX InferenceSession once per worker lifecycle.
 */
async function getSession() {
  if (!session) {
    //const modelUrl = `${import.meta.env.BASE_URL}models/dummy_chess.onnx`;
    //const modelUrl = `${import.meta.env.BASE_URL}models/chess_policy_network.onnx`;
    const modelUrl = `${import.meta.env.BASE_URL}models/chess_value_network.onnx`;
    session = await ort.InferenceSession.create(modelUrl, {
      executionProviders: ['wasm'],
    });
  }
  return session;
}

/**
 * Selects the best move for a given FEN position using a single-pass policy network
 * with deterministic greedy (argmax) selection.
 *
 * How it works:
 * 1. Encodes the current board state into a (1, 13, 8, 8) tensor and runs a single
 *    ONNX inference call to predict raw move logits across all 4,096 (64 x 64)
 *    origin-destination square pairs.
 * 2. Maps each legal move's `from` and `to` squares to its corresponding index
 *    (`fromIdx * 64 + toIdx`) to filter out illegal moves.
 * 3. Deterministically returns the legal move with the highest raw logit score.
 *
 * @param {string} fen - The current board position in FEN notation.
 * @returns {Promise<object|null>} The chosen chess.js verbose move object, or null if no legal moves exist.
 */
async function getBestMoveFromPolicyNetwork(fen) {
  const chess = new Chess(fen);
  const legalMoves = chess.moves({ verbose: true });

  if (legalMoves.length === 0) return null;
  if (legalMoves.length === 1) return legalMoves[0];

  const inferenceSession = await getSession();
  const boardData = encodeBoard(chess);
  const boardTensor = new ort.Tensor('float32', boardData, [1, 13, 8, 8]);
  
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

/**
 * Selects the best move for a given FEN position using a batched value network
 * and top-k sampling with a blunder guard.
 *
 * How it works:
 * 1. Evaluates all legal next-move board states in a single batched ONNX inference call.
 *    The value network outputs a score in [-1, 1] representing White's expected outcome
 *    (+1 = White winning, 0 = draw, -1 = Black winning), which is sign-flipped when
 *    it is Black's turn so higher values always favor the active player.
 * 2. Plays immediate checkmates right away without running network inference.
 * 3. Uses top-k sampling (k = 3) with a blunder guard of 0.15 (on the [-1, 1] scale),
 *    randomly selecting among up to the top 3 moves that score within 0.15 of the best move.
 *
 * @param {string} fen - The current board position in FEN notation.
 * @returns {Promise<object|null>} The chosen chess.js verbose move object, or null if no legal moves exist.
 */
async function getBestMoveFromValueNetwork(fen) {
  const chess = new Chess(fen);
  const legalMoves = chess.moves({ verbose: true });

  if (legalMoves.length === 0) return null;
  if (legalMoves.length === 1) return legalMoves[0];

  const batchSize = legalMoves.length;
  const batchData = new Float32Array(batchSize * 13 * 8 * 8);

  // 1. Generate the board tensor for every legal move
  for (let i = 0; i < batchSize; i++) {
    chess.move(legalMoves[i]);

    if (chess.isCheckmate()) {
      chess.undo();
      console.log(`Turn: ${chess.turn()} | Checkmate found: ${legalMoves[i].san}`);
      return legalMoves[i];
    }

    const encoded = encodeBoard(chess);
    batchData.set(encoded, i * 832);
    chess.undo();
  }

  // 2. Run batched inference
  const inferenceSession = await getSession();
  const inputTensor = new ort.Tensor('float32', batchData, [batchSize, 13, 8, 8]);
  const results = await inferenceSession.run({ board: inputTensor });
  const values = results.value.data;

  // 3. Pair moves with raw & player-oriented scores, sorted best to worst
  const isWhiteTurn = chess.turn() === 'w';
  const scoredMoves = legalMoves
    .map((m, i) => ({
      moveObj: m,
      move: m.san,
      rawScore: Number(values[i].toFixed(4)),
      oriented: isWhiteTurn ? values[i] : -values[i],
    }))
    .sort((a, b) => b.oriented - a.oriented);

  const maxScore = scoredMoves[0].oriented;

  // 4. Filter to top 3 moves within the 0.15 blunder guard
  const candidates = scoredMoves
    .filter((item) => maxScore - item.oriented <= 0.1) // was 0.15
    .slice(0, 3);

  // Log all moves (or just candidates)
  console.log(
    `Turn: ${chess.turn()} | Candidates:`,
    candidates.map(({ move, rawScore }) => ({ move, rawScore }))
  );

  // 5. Pick randomly from the qualifying top candidates
  const chosen = candidates[Math.floor(Math.random() * candidates.length)];
  return chosen.moveObj;
}

/**
 * Runs ONNX inference, masks out illegal moves, and picks the highest-scoring legal move.
 */
async function computerPlayerOnnxMove(fen) {
  //return getBestMoveFromPolicyNetwork(fen);
  return getBestMoveFromValueNetwork(fen);
}

export { computerPlayerOnnxMove };