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
    const modelUrl = `${import.meta.env.BASE_URL}models/chess_policy_network.onnx`;
    //const modelUrl = `${import.meta.env.BASE_URL}models/chess_value_network.onnx`;
    session = await ort.InferenceSession.create(modelUrl, {
      executionProviders: ['wasm'],
    });
  }
  return session;
}

async function getBestMoveFromPolicyNetwork(fen) {
  const chess = new Chess(fen);
  const legalMoves = chess.moves({ verbose: true });

  if (legalMoves.length === 0) return null;
  if (legalMoves.length === 1) return legalMoves[0];

  const batchSize = 1;
  const batchData = new Float32Array(batchSize * 13 * 8 * 8);

  // 1. Generate the board tensor
  const encoded = encodeBoard(chess);
  batchData.set(encoded);

  // 2. Run inference
  const inferenceSession = await getSession();
  const inputTensor = new ort.Tensor('float32', batchData, [batchSize, 13, 8, 8]);
  const results = await inferenceSession.run({ board: inputTensor });
  const logits = results.move_logits.data;
  
  // 3. Pair each legal move with its raw logit and sort highest first
  const sortedMoves = legalMoves
    .map((move) => {
      const fromIdx = squareToIndex(move.from);
      const toIdx = squareToIndex(move.to);
      const moveIndex = fromIdx * 64 + toIdx;

      return {
        move, // Keeps the full chess.js verbose move object
        logit: logits[moveIndex],
      };
    })
    .sort((a, b) => b.logit - a.logit);

  // 4. Log the top 3 moves and their raw logits
  console.log(
    sortedMoves.slice(0, 3).map(({ move, logit }) => ({
      san: move.san,
      logit,
    }))
  );

  return sortedMoves[0].move;
}

/**
 * Evaluates all legal moves from the current board state in a single ONNX batch.
 * Returns moves sorted best-first for the active player.
 */
async function evaluateLegalMoves(chess) {
  const legalMoves = chess.moves({ verbose: true });
  if (legalMoves.length === 0) return [];

  const isWhiteTurn = chess.turn() === 'w';
  const scoredMoves = [];
  const movesToEvaluate = [];

  // 1. Separate immediate terminal states from positions needing ONNX inference
  for (const move of legalMoves) {
    chess.move(move);

    if (chess.isCheckmate()) {
      // Immediate win for the side that just moved
      scoredMoves.push({ move, score: isWhiteTurn ? 100 : -100 });
    } else if (chess.isDraw()) {
      scoredMoves.push({ move, score: 0 });
    } else {
      movesToEvaluate.push({
        move,
        encoded: encodeBoard(chess),
      });
    }

    chess.undo();
  }

  // 2. Run a single batched ONNX inference for all non-terminal moves
  if (movesToEvaluate.length > 0) {
    const batchSize = movesToEvaluate.length;
    const batchData = new Float32Array(batchSize * 13 * 8 * 8);

    for (let i = 0; i < batchSize; i++) {
      batchData.set(movesToEvaluate[i].encoded, i * 832);
    }

    const inferenceSession = await getSession();
    const inputTensor = new ort.Tensor('float32', batchData, [batchSize, 13, 8, 8]);
    const results = await inferenceSession.run({ board: inputTensor });
    const values = results.value.data;

    for (let i = 0; i < batchSize; i++) {
      scoredMoves.push({
        move: movesToEvaluate[i].move,
        score: Number(values[i].toFixed(4)),
      });
    }
  }

  // 3. Sort best-first from the active player's perspective
  return scoredMoves.sort((a, b) =>
    isWhiteTurn ? b.score - a.score : a.score - b.score
  );
}

const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function orderMovesFast(moves) {
  return moves.sort((a, b) => {
    const scoreA =
      (a.captured ? 10 * PIECE_VALUES[a.captured] - PIECE_VALUES[a.piece] : 0) +
      (a.promotion ? 8 : 0);
    const scoreB =
      (b.captured ? 10 * PIECE_VALUES[b.captured] - PIECE_VALUES[b.piece] : 0) +
      (b.promotion ? 8 : 0);
    return scoreB - scoreA;
  });
}

// A. Standalone 1-ply move selection
async function getBestMoveFromValueNetwork(fen) {
  const chess = new Chess(fen);
  const sortedMoves = await evaluateLegalMoves(chess);

  if (sortedMoves.length === 0) return null;

  console.log(
    sortedMoves.slice(0, 3).map(({ move, score }) => ({
      san: move.san,
      score,
    }))
  );

  return sortedMoves[0].move;
}

// B. Alpha-Beta search stopping at depth === 1
async function alphabeta(chess, depth, alpha, beta, isMaximizing) {
  if (chess.isCheckmate()) return isMaximizing ? -100 : 100;
  if (chess.isDraw()) return 0;

  // At depth === 1, evaluate all legal moves in one batch and return the best score
  if (depth === 1) {
    const sortedMoves = await evaluateLegalMoves(chess);
    return sortedMoves[0].score; // Already sorted highest for White, lowest for Black
  }

  // Generate and sort internal moves using MVV-LVA before recursing
  const legalMoves = orderMovesFast(chess.moves({ verbose: true }));
  
  if (isMaximizing) {
    let maxEval = -Infinity;
    for (const move of legalMoves) {
      chess.move(move);
      const evaluation = await alphabeta(chess, depth - 1, alpha, beta, false);
      chess.undo();
      maxEval = Math.max(maxEval, evaluation);
      alpha = Math.max(alpha, evaluation);
      if (beta <= alpha) break;
    }
    return maxEval;
  } else {
    let minEval = Infinity;
    for (const move of legalMoves) {
      chess.move(move);
      const evaluation = await alphabeta(chess, depth - 1, alpha, beta, true);
      chess.undo();
      minEval = Math.min(minEval, evaluation);
      beta = Math.min(beta, evaluation);
      if (beta <= alpha) break;
    }
    return minEval;
  }
}

/**
 * Finds the best move using Alpha-Beta search with batched leaf evaluation.
 *
 * @param {string} fen - Current board FEN
 * @param {number} depth - Total search depth in plies (must be >= 1)
 * @returns {Promise<object|null>} Best chess.js verbose move object
 */
async function getBestMoveWithAlphaBeta(fen, depth = 2) {
  const chess = new Chess(fen);
  const legalMoves = chess.moves({ verbose: true });

  if (legalMoves.length === 0) return null;
  if (legalMoves.length === 1) return legalMoves[0];

  // For depth 1, evaluateLegalMoves already handles the 1-ply batch directly
  if (depth <= 1) {
    const sortedMoves = await evaluateLegalMoves(chess);
    return sortedMoves[0].move;
  }

  const isWhiteTurn = chess.turn() === 'w';
  let bestMove = null;
  let bestScore = isWhiteTurn ? -Infinity : Infinity;
  let alpha = -Infinity;
  let beta = Infinity;

  // Order root moves using MVV-LVA
  const orderedRootMoves = orderMovesFast(legalMoves);
  
  for (const move of orderedRootMoves) {
    chess.move(move);
    // Search depth - 1 plies deeper for the opponent
    const score = await alphabeta(chess, depth - 1, alpha, beta, !isWhiteTurn);
    chess.undo();

    if (isWhiteTurn) {
      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
      }
      alpha = Math.max(alpha, score);
    } else {
      if (score < bestScore) {
        bestScore = score;
        bestMove = move;
      }
      beta = Math.min(beta, score);
    }
  }

  console.log(`Depth ${depth} best move: ${bestMove.san} (score: ${bestScore})`);
  return bestMove;
}

/**
 * Runs ONNX inference, masks out illegal moves, and picks the highest-scoring legal move.
 */
async function computerPlayerOnnxMove(fen) {
  return getBestMoveFromPolicyNetwork(fen);
  //return getBestMoveFromValueNetwork(fen);
  //return getBestMoveWithAlphaBeta(fen);
}

export { computerPlayerOnnxMove };