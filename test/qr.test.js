import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, qrText, reedSolomon, dataCodewords, alignmentPositions, formatBits, versionBits } from '../src/qr.js';

test('matches the tables in the standard', () => {
  // Byte capacity at level M, versions 1-10.
  const capacity = v => Math.floor((dataCodewords(v) * 8 - 4 - (v < 10 ? 8 : 16)) / 8);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(capacity), [14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
  assert.deepEqual(alignmentPositions(2), [6, 18]);
  assert.deepEqual(alignmentPositions(7), [6, 22, 38]);
  assert.deepEqual(alignmentPositions(10), [6, 28, 50]);
  assert.equal(formatBits(0), 0b101010000010010);
  assert.equal(formatBits(5), 0b100000011001110);
  assert.equal(formatBits(7), 0b100101010100000);
  assert.equal(versionBits(7), 0x07c94);
  assert.equal(versionBits(10), 0x0a4d3);
});

test('error correction matches the worked "HELLO WORLD" 1-M example', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(reedSolomon(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

// Reads a symbol back the way a scanner would, written separately from the encoder.
function decode({ version, size, modules }) {
  const format = [0, 1, 2, 3, 4, 5, 7, 8].map(y => modules[y][8]).concat([7, 5, 4, 3, 2, 1, 0].map(x => modules[8][x]))
    .reduce((acc, dark, i) => acc | (Number(dark) << i), 0) ^ 0x5412;
  const level = format >>> 13;
  const mask = (format >>> 10) & 7;
  const align = alignmentPositions(version);
  const isFunction = (x, y) => {
    if (x === 6 || y === 6) return true;
    if ((x < 9 && y < 9) || (x >= size - 8 && y < 9) || (x < 9 && y >= size - 8)) return true;
    if (version >= 7 && ((x >= size - 11 && y < 6) || (y >= size - 11 && x < 6))) return true;
    return align.some((ax, i) => align.some((ay, j) => {
      const corner = (i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0);
      return !corner && Math.abs(x - ax) <= 2 && Math.abs(y - ay) <= 2;
    }));
  };
  const flip = [
    (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ][mask];
  const bits = [];
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let k = 0; k < size; k++) {
      const y = upward ? size - 1 - k : k;
      for (const x of [col, col - 1]) if (!isFunction(x, y)) bits.push(modules[y][x] !== flip(x, y));
    }
    upward = !upward;
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

  const blocks = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5][version];
  const ecc = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26][version];
  const total = bytes.length;
  const longCount = total % blocks;
  const shortData = Math.floor(total / blocks) - ecc;
  const lengths = Array.from({ length: blocks }, (_, i) => shortData + (i >= blocks - longCount ? 1 : 0));
  const parts = lengths.map(() => []);
  let p = 0;
  for (let i = 0; i < shortData + 1; i++) lengths.forEach((len, j) => { if (i < len) parts[j].push(bytes[p++]); });
  for (let i = 0; i < ecc; i++) parts.forEach(part => part.push(bytes[p++]));
  const data = [];
  for (const part of parts) {
    const body = part.slice(0, -ecc);
    assert.deepEqual(reedSolomon(body, ecc), part.slice(-ecc), 'error correction checks out');
    data.push(...body);
  }
  const stream = data.flatMap(b => [7, 6, 5, 4, 3, 2, 1, 0].map(i => (b >>> i) & 1));
  const read = (from, n) => stream.slice(from, from + n).reduce((a, b) => (a << 1) | b, 0);
  assert.equal(read(0, 4), 0b0100, 'byte mode');
  const countBits = version < 10 ? 8 : 16;
  const length = read(4, countBits);
  const text = Buffer.from(Array.from({ length }, (_, i) => read(4 + countBits + i * 8, 8))).toString('utf8');
  return { level, text };
}

test('symbols read back to the text they encode', () => {
  const samples = [
    'a',
    'HELLO WORLD',
    'https://example-tunnel-words.trycloudflare.com/kR3v9TqZpX2mLw8NbYc4dHf1gJ6sAe7u/',
    'é'.repeat(60),
    'x'.repeat(122),
    'y'.repeat(213),
  ];
  for (const text of samples) {
    const symbol = encode(text);
    assert.equal(symbol.size, symbol.version * 4 + 17);
    const back = decode(symbol);
    assert.equal(back.level, 0, 'level M');
    assert.equal(back.text, text);
  }
  assert.equal(encode('y'.repeat(213)).version, 10);
  assert.throws(() => encode('z'.repeat(214)), /too long/);
});

test('finder patterns sit in three corners', () => {
  const { size, modules } = encode('hopd');
  const ring = (x0, y0) => [0, 1, 2, 3, 4, 5, 6].map(d => [modules[y0][x0 + d], modules[y0 + d][x0], modules[y0 + 1][x0 + 1]]);
  for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    assert.ok(ring(x, y).every(([top, left, inner]) => top && left && !inner));
    assert.ok(modules[y + 3][x + 3], 'dark center');
  }
});

test('the terminal version keeps a light border around the code', () => {
  const lines = qrText('hopd').split('\n');
  const { size } = encode('hopd');
  assert.equal(lines[0], '█'.repeat(size + 4));
  assert.ok(lines.every(l => [...l].length === size + 4));
  assert.ok(lines.slice(0, -1).every(l => l.startsWith('██') && l.endsWith('██')));
  assert.equal(lines.at(-1), '▀'.repeat(size + 4), 'odd height ends on a half row');
});
