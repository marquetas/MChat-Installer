import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFileLogger, normalizeErrorPayload } from '../server/utils/logger.js';

test('logger writes lines to the provided file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mchat-log-'));
  const logPath = path.join(dir, 'app.log');
  const logger = createFileLogger(logPath);
  logger.info('hello world', { userId: 'u1', kind: 'test' });
  logger.error(new Error('boom'), { route: '/dm' });

  const content = fs.readFileSync(logPath, 'utf8');
  assert.match(content, /\[INFO\] hello world/);
  assert.match(content, /userId=u1/);
  assert.match(content, /\[ERROR\] Error: boom/);
  assert.match(content, /route=\/dm/);
});

test('normalizeErrorPayload keeps message and stack', () => {
  const payload = normalizeErrorPayload(new Error('boom'));
  assert.equal(payload.name, 'Error');
  assert.equal(payload.message, 'boom');
  assert.ok(payload.stack.includes('Error: boom'));
});
