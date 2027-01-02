// Packs an ONNX model for the download (see lab/packed_model.js): node scripts/pack_model.mjs model.onnx packed.bin
import {readFileSync, writeFileSync} from 'node:fs';
import {pack} from '../lab/packed_model.js';

const [from, to] = process.argv.slice(2);
const bytes = new Uint8Array(readFileSync(from)), packed = pack(bytes);
writeFileSync(to, packed);
console.log(`${from}: ${(bytes.length / 1e6).toFixed(1)} MB → ${to}: ${(packed.length / 1e6).toFixed(1)} MB`);
