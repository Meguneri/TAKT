import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const base = 'src-tauri/gen/android/app/src/main/';
const source = name => readFileSync(`${base}java/chat/meguneri/takt/${name}.kt`, 'utf8');

test('token refresh is scheduled durably, constrained to a network, and scoped to registration generation', () => {
  const service = source('TaktFirebaseMessagingService');
  assert.match(service, /PushTokenRefreshJob\.enqueue\(this\)/);
  assert.doesNotMatch(service, /thread\(name = "takt-fcm-token-refresh"/);
  const job = source('PushTokenRefreshJob');
  assert.match(job, /setPersisted\(true\)/);
  assert.match(job, /setRequiredNetworkType\(JobInfo\.NETWORK_TYPE_ANY\)/);
  assert.match(job, /setBackoffCriteria\(30_000, JobInfo\.BACKOFF_POLICY_EXPONENTIAL\)/);
  assert.match(job, /instanceFollowRedirects = false/);
  assert.match(job, /PushTokenRefreshPolicy\.current/);
  const manifest = readFileSync(`${base}AndroidManifest.xml`, 'utf8');
  assert.match(manifest, /RECEIVE_BOOT_COMPLETED/);
  assert.match(manifest, /android:name="\.PushTokenRefreshJob"[\s\S]*?android:permission="android.permission.BIND_JOB_SERVICE"/);
});

test('logout cancels pending job, registration uses current Firebase token, launch recovers missing job', () => {
  const bridge = source('NativePushBridge');
  assert.match(bridge, /PushTokenRefreshJob\.cancel\(context\)/);
  assert.match(bridge, /PushTokenRefreshJob\.enqueue\(context\)/);
  assert.match(source('MainActivity'), /PushTokenRefreshJob\.resume\(this\)/);
});
