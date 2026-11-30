import { computerPlayerMove } from './computerPlayer.js';
import { computerPlayerOnnxMove } from './computerPlayerOnnx.js';

self.onmessage = async (event) => {
  const { requestId, fen } = event.data;

  try {
    //const move = computerPlayerMove(fen);
    const move = await computerPlayerOnnxMove(fen);
    self.postMessage({ requestId, move });
  } catch (error) {
    console.error('[ONNX Worker] Error:', error);
    self.postMessage({ requestId, error: error.message });
  }
};
