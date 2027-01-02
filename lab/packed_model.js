// A model file made a quarter of the size for the download, and put back together in the browser. Its big weights are
// kept in 8 bits with a scale for each output channel, and turned back into ordinary numbers as it loads: ONNX Runtime
// then runs it on the graphics chip at full speed. (A model quantised the usual way runs its 8-bit sums on the processor:
// 0.5 s a person instead of 4 ms.) Made with scripts/pack_model.mjs. Pure, no DOM.
//
// The file: 'PDM1', the length of the header (uint32), the header (JSON: {size, parts: [{at, channels, count}]}, at:
// where in the model the weights go), the scales (float32, a part after another), the weights (int8, the same way), then
// everything else in the model, in order.
const MAGIC = 'PDM1', BIG = 2048;   // weights fewer than this stay as they are

/** Reads protobuf fields: [{field, wire, from, to}] of the bytes from..to (from, to: the value). */
function* fields(bytes, from, to) {
  const varint = () => {
    let value = 0, scale = 1, byte;
    do { byte = bytes[from++]; value += (byte & 127) * scale; scale *= 128; } while (byte & 128);
    return value;
  };
  while (from < to) {
    const key = varint(), field = Math.floor(key / 8), wire = key % 8;
    if (wire === 0) { const value = varint(); yield {field, wire, value}; continue; }
    const size = wire === 2 ? varint() : wire === 5 ? 4 : wire === 1 ? 8 : NaN;
    if (Number.isNaN(size)) throw Error(`not a model this can read (wire type ${wire})`);
    yield {field, wire, from, to: from + size};
    from += size;
  }
}

/** Where the model keeps its big lists of ordinary (float32) weights: [{at, count, channels}]. */
export function weightsIn(bytes) {
  const out = [];
  for (const graph of fields(bytes, 0, bytes.length)) {
    if (graph.field !== 7) continue;
    for (const tensor of fields(bytes, graph.from, graph.to)) {
      if (tensor.field !== 5) continue;
      const dims = [];
      let type = 0, raw = null;
      for (const part of fields(bytes, tensor.from, tensor.to)) {
        if (part.field === 1 && part.wire === 0) dims.push(part.value);
        else if (part.field === 1) for (let i = part.from; i < part.to;) { let v = 0, s = 1, b; do { b = bytes[i++]; v += (b & 127) * s; s *= 128; } while (b & 128); dims.push(v); }
        else if (part.field === 2) type = part.value;
        else if (part.field === 9) raw = part;
      }
      if (type !== 1 || !raw || dims.length < 2) continue;
      const count = (raw.to - raw.from) / 4;
      if (count >= BIG) out.push({at: raw.from, count, channels: dims[0]});
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

export function pack(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), parts = weightsIn(bytes);
  const scales = [], weights = [], rest = [];
  let from = 0;
  for (const {at, count, channels} of parts) {
    const each = count / channels, small = new Int8Array(count);
    const scale = new Float32Array(channels);
    for (let c = 0; c < channels; c++) {
      let most = 0;
      for (let i = c * each; i < (c + 1) * each; i++) most = Math.max(most, Math.abs(view.getFloat32(at + i * 4, true)));
      scale[c] = most / 127 || 1;
      for (let i = c * each; i < (c + 1) * each; i++) small[i] = Math.round(view.getFloat32(at + i * 4, true) / scale[c]);
    }
    scales.push(new Uint8Array(scale.buffer));
    weights.push(new Uint8Array(small.buffer));
    rest.push(bytes.subarray(from, at));
    from = at + count * 4;
  }
  rest.push(bytes.subarray(from));
  const header = new TextEncoder().encode(JSON.stringify({size: bytes.length, parts}));
  const start = new Uint8Array(8);
  start.set(new TextEncoder().encode(MAGIC));
  new DataView(start.buffer).setUint32(4, header.length, true);
  const all = [start, header, ...scales, ...weights, ...rest];
  const out = new Uint8Array(all.reduce((sum, list) => sum + list.length, 0));
  let at = 0;
  for (const list of all) { out.set(list, at); at += list.length; }
  return out;
}

export function unpack(bytes) {
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== MAGIC) throw Error('not a packed model');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), length = view.getUint32(4, true);
  const {size, parts} = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length)));
  const out = new Uint8Array(size), to = new DataView(out.buffer);
  let scaleAt = 8 + length, weightAt = scaleAt + parts.reduce((sum, p) => sum + p.channels * 4, 0);
  let restAt = weightAt + parts.reduce((sum, p) => sum + p.count, 0), from = 0;
  for (const {at, count, channels} of parts) {
    const each = count / channels;
    out.set(bytes.subarray(restAt, restAt + at - from), from);
    restAt += at - from;
    for (let c = 0, i = 0; c < channels; c++) {
      const scale = view.getFloat32(scaleAt + c * 4, true);
      for (let k = 0; k < each; k++, i++) to.setFloat32(at + i * 4, view.getInt8(weightAt + i) * scale, true);
    }
    scaleAt += channels * 4;
    weightAt += count;
    from = at + count * 4;
  }
  out.set(bytes.subarray(restAt), from);
  return out;
}
