// Minimal Mapbox Vector Tile decoder: just enough to read the line features of
// one layer. No dependencies. Input is the uncompressed protobuf (browsers
// undo gzip transfer encoding themselves).
// Format: https://github.com/mapbox/vector-tile-spec/tree/master/2.1

const utf8 = new TextDecoder();

/** Walks the fields of one protobuf message, calling onField(number, value).
 * Varints arrive as Numbers (exact up to 2^53), length-delimited fields as
 * Uint8Array views, fixed-width fields as DataViews. */
function readMessage(bytes, onField) {
  const r = { bytes, pos: 0 };
  while (r.pos < bytes.length) {
    const tag = readVarint(r);
    const wire = tag & 7;
    let value;
    if (wire === 0) {
      value = readVarint(r);
    } else {
      const len = wire === 2 ? readVarint(r) : wire === 1 ? 8 : wire === 5 ? 4 : NaN;
      if (!(r.pos + len <= bytes.length)) throw new Error('malformed vector tile');
      value = wire === 2
        ? bytes.subarray(r.pos, r.pos + len)
        : new DataView(bytes.buffer, bytes.byteOffset + r.pos, len);
      r.pos += len;
    }
    onField(tag >>> 3, value);
  }
}

function readVarint(r) {
  let value = 0;
  let scale = 1; // multiply rather than shift: values can exceed 32 bits
  for (;;) {
    if (r.pos >= r.bytes.length) throw new Error('malformed vector tile');
    const b = r.bytes[r.pos++];
    value += (b & 0x7f) * scale;
    if (b < 0x80) return value;
    scale *= 128;
  }
}

function readPackedVarints(bytes) {
  const r = { bytes, pos: 0 };
  const out = [];
  while (r.pos < bytes.length) out.push(readVarint(r));
  return out;
}

const unzigzag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);

function readValue(bytes) {
  let value = null;
  readMessage(bytes, (field, v) => {
    if (field === 1) value = utf8.decode(v);
    else if (field === 2) value = v.getFloat32(0, true);
    else if (field === 3) value = v.getFloat64(0, true);
    else if (field === 4 || field === 5) value = v;
    else if (field === 6) value = unzigzag(v);
    else if (field === 7) value = v !== 0;
  });
  return value;
}

/** Geometry commands -> array of lines, each an array of [x, y] tile units. */
function readLines(commands) {
  const lines = [];
  let x = 0;
  let y = 0;
  let i = 0;
  while (i < commands.length) {
    const op = commands[i] & 7;
    const count = commands[i] >>> 3;
    i++;
    if (op !== 1 && op !== 2) continue; // ClosePath: no parameters, not used by lines
    for (let k = 0; k < count && i + 1 < commands.length; k++) {
      x += unzigzag(commands[i++]);
      y += unzigzag(commands[i++]);
      if (op === 1) lines.push([]);
      lines[lines.length - 1]?.push([x, y]);
    }
  }
  return lines;
}

/** Decodes the line features of layer `layerName`. Returns
 * { extent, features: [{ id, properties, lines }] }; a tile without that
 * layer gives an empty feature list. Coordinates outside 0..extent are in
 * the tile's buffer. */
export function decodeLineLayer(bytes, layerName) {
  let result = { extent: 4096, features: [] };
  readMessage(bytes, (field, layerBytes) => {
    if (field !== 3) return;
    let name = null;
    let extent = 4096;
    const keys = [];
    const values = [];
    const rawFeatures = [];
    readMessage(layerBytes, (f, v) => {
      if (f === 1) name = utf8.decode(v);
      else if (f === 2) rawFeatures.push(v);
      else if (f === 3) keys.push(utf8.decode(v));
      else if (f === 4) values.push(v);
      else if (f === 5) extent = v;
    });
    if (name !== layerName) return;

    const features = [];
    for (const raw of rawFeatures) {
      let id;
      let type = 0;
      let tags = [];
      let geometry = [];
      readMessage(raw, (f, v) => {
        if (f === 1) id = v;
        else if (f === 2) tags = readPackedVarints(v);
        else if (f === 3) type = v;
        else if (f === 4) geometry = readPackedVarints(v);
      });
      if (type !== 2) continue; // LineString
      const properties = {};
      for (let i = 0; i + 1 < tags.length; i += 2) {
        if (values[tags[i + 1]]) properties[keys[tags[i]]] = readValue(values[tags[i + 1]]);
      }
      features.push({ id, properties, lines: readLines(geometry) });
    }
    result = { extent, features };
  });
  return result;
}
