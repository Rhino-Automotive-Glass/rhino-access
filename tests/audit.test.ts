import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditSearch, startSearch } from '@/app/lib/audit/search';

const entry = {
  id: 'first', action: 'update', resource_type: 'role', resource_id: null,
  user_id: null, user_email: null, server_recorded: true, created_at: '2026-01-01',
  old_data: null, new_data: null,
};
const page = { data: [entry], total: 2, hasMore: true };

function loaded() {
  const initial = startSearch('role');
  return auditSearch(initial, { type: 'success', request: initial.request!, page });
}

test('failed search cannot display the previous rows, count or load-more control', () => {
  const next = auditSearch(loaded(), { type: 'search', filter: 'invite' });
  assert.deepEqual(next.data, []);
  assert.equal(next.total, 0);
  const failed = auditSearch(next, { type: 'failure', request: next.request!, message: 'Offline' });
  assert.equal(failed.error, 'Offline');
  assert.equal(failed.request, null);
  assert.equal(failed.hasMore, false);
  assert.deepEqual(failed.data, []);
  assert.equal(failed.total, 0);
  const retry = auditSearch(failed, { type: 'refresh' });
  assert.equal(retry.filter, 'invite');
  assert.equal(retry.request?.offset, 0);
  assert.equal(retry.error, null);
});

test('late pages and errors cannot replace a newer search or refresh', () => {
  const more = auditSearch(loaded(), { type: 'more' });
  const next = auditSearch(more, { type: 'search', filter: 'new' });
  assert.equal(auditSearch(next, { type: 'success', request: more.request!, page }), next);
  const refreshed = auditSearch(next, { type: 'refresh' });
  assert.equal(auditSearch(refreshed, {
    type: 'failure', request: next.request!, message: 'Old error',
  }), refreshed);
});

test('failed continuation keeps only confirmed rows and retries at the same offset', () => {
  const more = auditSearch(loaded(), { type: 'more' });
  const failed = auditSearch(more, { type: 'failure', request: more.request!, message: 'Retry' });
  assert.deepEqual(failed.data, [entry]);
  assert.equal(failed.total, 2);
  const retry = auditSearch(failed, { type: 'more' });
  assert.equal(retry.request?.offset, 1);
  const done = auditSearch(retry, {
    type: 'success', request: retry.request!,
    page: { data: [{ ...entry, id: 'second' }], total: 2, hasMore: false },
  });
  assert.deepEqual(done.data.map(row => row.id), ['first', 'second']);
  assert.equal(done.error, null);
  assert.equal(done.hasMore, false);
});
