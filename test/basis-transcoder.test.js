// three's KTX2 (Basis) transcoder has to run under the page's policy, which refuses eval: what the
// app serves is run here by a Node that refuses it too, and made to read a KTX2 texture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { findThree, withoutEval } from '../src/viewer.js';
import { KTX2_GLB } from '../desktop/lib/smoke-fixtures.js';

test('the served Basis transcoder reads a KTX2 texture without eval', { skip: !findThree() && 'three is not installed' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mm-basis-'));
  try {
    const libs = join(findThree(), 'examples', 'jsm', 'libs', 'basis');
    await writeFile(join(dir, 'transcoder.cjs'), withoutEval(await readFile(join(libs, 'basis_transcoder.js'), 'utf8')));
    const glb = Buffer.from(KTX2_GLB, 'base64');
    const start = glb.indexOf(Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb]));
    await writeFile(join(dir, 'texture.ktx2'), glb.subarray(start));
    await writeFile(
      join(dir, 'run.cjs'),
      `const { readFileSync } = require('node:fs');
      const BASIS = require('./transcoder.cjs');
      BASIS({ wasmBinary: readFileSync(${JSON.stringify(join(libs, 'basis_transcoder.wasm'))}) }).then((basis) => {
        basis.initializeBasis();
        const file = new basis.KTX2File(new Uint8Array(readFileSync(__dirname + '/texture.ktx2')));
        const header = file.getHeader();
        const out = { valid: file.isValid(), width: file.getWidth(), height: header.pixelHeight, started: file.startTranscoding() };
        const RGBA32 = 13;
        const pixels = new Uint8Array(file.getImageTranscodedSizeInBytes(0, 0, 0, RGBA32));
        out.transcoded = file.transcodeImage(pixels, 0, 0, 0, RGBA32, 0, -1, -1);
        out.bytes = pixels.length;
        file.close();
        file.delete();
        console.log(JSON.stringify(out));
      });`,
    );
    const { stdout } = await promisify(execFile)(process.execPath, ['--disallow-code-generation-from-strings', join(dir, 'run.cjs')]);
    const out = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.deepEqual({ ...out, valid: Boolean(out.valid), started: Boolean(out.started), transcoded: Boolean(out.transcoded) }, { valid: true, width: 4, height: 4, started: true, transcoded: true, bytes: 64 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
