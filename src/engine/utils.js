// Channel mapping matching your PyTorch model (0-5 White, 6-11 Black)
export const PIECE_TO_CHANNEL = {
  w: { p: 0, n: 1, b: 2, r: 3, q: 4, k: 5 },
  b: { p: 6, n: 7, b: 8, r: 9, q: 10, k: 11 },
};

/**
 * Converts a chess.js instance into a flat Float32Array of shape (1, 13, 8, 8).
 * Channels 0–11: Piece placements (White & Black).
 * Channel 12: Side to move (1.0 if White's turn, 0.0 if Black's turn).
 */
export function encodeBoard(chess) {
  const data = new Float32Array(1 * 13 * 8 * 8);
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

  // Channel 12: Fill all 64 squares with 1.0 if it's White's turn
  if (chess.turn() === 'w') {
    data.fill(1.0, 12 * 64, 13 * 64);
  }

  return data;
}

/**
 * Converts algebraic square notation (e.g., "e2") to a 0-63 index
 * matching row-major board order (a8 = 0, h1 = 63).
 */
export function squareToIndex(square) {
  const file = square.charCodeAt(0) - 97;
  const rank = 8 - parseInt(square[1], 10);
  return rank * 8 + file;
}

