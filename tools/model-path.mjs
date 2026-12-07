// Path to the whole model file for the Node tools: $MODEL, or the app's split parts joined into tools/.tmp/.
import fs from 'fs';
export function modelPath() {
  if (process.env.MODEL) return process.env.MODEL;
  const root = new URL('..', import.meta.url).pathname, out = root + 'tools/.tmp/phoneme.onnx';
  if (!fs.existsSync(out)) {
    const parts = [0, 1, 2].map(i => `${root}app/model/phoneme.onnx.part${i}`);
    if (!parts.every(p => fs.existsSync(p))) throw new Error('No model: set MODEL=/path/to/phoneme.onnx, or put the parts in app/model/');
    fs.mkdirSync(root + 'tools/.tmp', { recursive: true });
    fs.writeFileSync(out, Buffer.concat(parts.map(p => fs.readFileSync(p))));
  }
  return out;
}
