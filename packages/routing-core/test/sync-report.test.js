import test from 'node:test';
import assert from 'node:assert/strict';
import { describeSync } from '../../../src/ui/sync-report.js';

const scope = [{ globalId: 'g', elementTag: 'AT8.01.03', localId: 963 }];

test('unknown receipts stay distinct from failures and never expose backend text', () => {
  const report = describeSync('push', {
    result: { reason: 'unknown-outcome', committedCount: 2, failedCount: 1, unsentCount: 3, unknownOutcome: true },
    error: { message: 'secret', code: 'UNVERIFIED_WRITE', partial: { failedRows: [{ ifcGlobalId: 'g' }] } },
  }, scope);
  assert.equal(report.counts, '2 saved · 1 unconfirmed · 3 unsent');
  assert.equal(report.groups.get('Unconfirmed batch')[0].name, 'AT8.01.03 · #963');
  assert.doesNotMatch(JSON.stringify(report), /secret/);
  assert.match(report.action, /Compare again/);
});

test('zero commits is a failure and permissions guide the next action', () => {
  const report = describeSync('push', {
    result: { reason: 'partial-write', committedCount: 0, failedCount: 44, unsentCount: 0 },
    error: { status: 403, code: 'untrusted' },
  });
  assert.equal(report.title, 'To DB · Failed');
  assert.match(report.action, /access/);
  assert.equal(report.technical, 'partial-write · HTTP 403');
});

test('pull groups skipped and unmatched elements independently', () => {
  const report = describeSync('pull', {
    result: { ok: true, plan: { summary: { skippedIds: ['g'], unmatchedGlobalIds: ['b'] } } },
    tone: 'warning', toastMessage: 'From DB · No changes applied',
  }, scope);
  assert.equal(report.groups.get('Existing value kept')[0].localId, 963);
  assert.equal(report.groups.get('No DB row')[0].gid, 'b');
  assert.equal(describeSync('pull', { result: { ok: true } }), null);
  assert.equal(describeSync('push', { result: { reason: 'cancelled' } }), null);
});
