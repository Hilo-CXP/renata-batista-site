import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { dataDirIsPersistent, preserveAgendaFile } from './db.js';

test('reconhece o disco montado no caminho da agenda', () => {
  const mounts = [
    '/dev/root / ext4 rw 0 0',
    '/dev/sdb /opt/render/project/src/data ext4 rw 0 0',
  ].join('\n');
  assert.equal(dataDirIsPersistent(mounts, '/opt/render/project/src/data'), true);
  assert.equal(dataDirIsPersistent(mounts, '/opt/render/project/src'), false);
  assert.equal(dataDirIsPersistent(mounts, '/tmp'), false);
});

test('aceita espaço escapado no caminho montado', () => {
  const mounts = '/dev/sdb /var/data\\040agenda ext4 rw 0 0\n';
  assert.equal(dataDirIsPersistent(mounts, '/var/data agenda'), true);
});

test('restaura a agenda quando o arquivo sumiu e a cópia ficou', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-'));
  const file = path.join(dir, 'agenda.db');
  fs.writeFileSync(`${file}.bak`, 'consultas');
  assert.equal(preserveAgendaFile(file), 'restored');
  assert.equal(fs.readFileSync(file, 'utf8'), 'consultas');
});

test('não troca uma cópia maior por um arquivo menor', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-'));
  const file = path.join(dir, 'agenda.db');
  fs.writeFileSync(file, 'x');
  fs.writeFileSync(`${file}.bak`, 'consultas-antigas');
  assert.equal(preserveAgendaFile(file), 'kept-backup');
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), 'consultas-antigas');
});
