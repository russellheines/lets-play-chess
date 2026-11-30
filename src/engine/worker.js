//import { computerPlayerMove } from './computerPlayer.js';
import { computerPlayerOnnxMove } from './computerPlayerOnnx.js';
//import { computerPlayerMove } from './computerPlayerValue.js';

self.onmessage = async (event) => {
  const { requestId, fen } = event.data;

  try {
    //const move = computerPlayerMove(fen);
    const move = await computerPlayerOnnxMove(fen);
    //const move = await computerPlayerMove(fen);
    self.postMessage({ requestId, move });
  } catch (error) {
    console.error('[ONNX Worker] Error:', error);
    self.postMessage({ requestId, error: error.message });
  }
};
