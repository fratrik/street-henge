// Regenerates tests/tile_14_4594_6438.pbf: the real OpenFreeMap tile covering
// Franklin Street, Chapel Hill, trimmed to its transportation_name layer.
// Needs the network; the tests themselves do not.
// Usage: node tests/make_tile_fixture.mjs
import fs from 'node:fs';

const { tiles } = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const url = tiles[0].replace('{z}', 14).replace('{x}', 4594).replace('{y}', 6438);
const tile = Buffer.from(await (await fetch(url)).arrayBuffer());

let pos = 0;
const varint = () => {
  let value = 0;
  for (let scale = 1; ; scale *= 128) {
    const b = tile[pos++];
    value += (b & 0x7f) * scale;
    if (b < 0x80) return value;
  }
};
const kept = [];
while (pos < tile.length) {
  const start = pos;
  varint(); // tag: a tile's only fields are length-delimited layers
  const end = varint() + pos;
  // A layer starts with its version (2 bytes) and name; look just there.
  if (tile.subarray(pos, pos + 40).includes('\x13transportation_name')) kept.push(tile.subarray(start, end));
  pos = end;
}
fs.writeFileSync(new URL('tile_14_4594_6438.pbf', import.meta.url), Buffer.concat(kept));
console.log(`${url}: kept ${kept.length} layer(s), ${Buffer.concat(kept).length} bytes`);
