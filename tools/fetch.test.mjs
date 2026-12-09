import test from 'node:test';
import assert from 'node:assert/strict';
import { readLatestYml } from './fetch.mjs';

// Trimmed from the real latest-mac.yml: the arm64 file is not the first entry.
const mac = `version: 1.4.299
files:
  - url: Orca-1.4.299-mac.zip
    sha512: eGl4LXNlYzEyOA==
    size: 278342548
  - url: Orca-1.4.299-arm64-mac.zip
    sha512: YXJtNjQtc2VjMTI4
    size: 270730901
path: Orca-1.4.299-mac.zip
sha512: eGl4LXNlYzEyOA==
`;

test('reads every files entry and keeps the first as the default', () => {
  const latest = readLatestYml(mac);
  assert.equal(latest.version, '1.4.299');
  assert.equal(latest.files.length, 2);
  assert.deepEqual(latest.files[1],
    { asset: 'Orca-1.4.299-arm64-mac.zip', sha512: 'YXJtNjQtc2VjMTI4', size: 270730901 });
  assert.equal(latest.asset, 'Orca-1.4.299-mac.zip');
  assert.equal(latest.sha512, 'eGl4LXNlYzEyOA==');
  assert.equal(latest.size, 278342548);
  assert.equal(latest.path, 'Orca-1.4.299-mac.zip');
});

test('requires a version and at least one file entry', () => {
  assert.throws(() => readLatestYml('version: 1.4.299\n'), /does not look like an Orca update file/);
  assert.throws(() => readLatestYml('files:\n  - url: x\n'), /does not look like an Orca update file/);
});
