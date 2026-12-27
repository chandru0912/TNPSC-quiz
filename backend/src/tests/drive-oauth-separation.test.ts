import assert from 'node:assert/strict';
import { validateDriveOAuthConfig } from '../services/driveOAuthService';

// Admin Drive must use its own OAuth client. The student login client
// (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) must never be used as a fallback,
// otherwise the restricted drive.readonly scope lands on the student app and
// Google shows the unverified-app warning on that app.
const saved = { ...process.env };
try {
  delete process.env.GOOGLE_DRIVE_CLIENT_ID;
  delete process.env.GOOGLE_DRIVE_CLIENT_SECRET;
  process.env.GOOGLE_CLIENT_ID = '123456789012-studentclient.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'student-secret';

  const fallbackCfg = validateDriveOAuthConfig('localhost:5000');
  assert.equal(fallbackCfg.valid, false, 'Drive config must be invalid without dedicated credentials');
  assert.equal(fallbackCfg.clientId, '', 'Student client id must not be used for Drive');
  assert.ok(
    fallbackCfg.errors.some((e) => e.includes('GOOGLE_DRIVE_CLIENT_ID')),
    'Error must name the dedicated Drive client id variable'
  );

  process.env.GOOGLE_DRIVE_CLIENT_ID = '123456789012-driveclient.apps.googleusercontent.com';
  process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'drive-secret';
  const dedicatedCfg = validateDriveOAuthConfig('localhost:5000');
  assert.equal(dedicatedCfg.valid, true, dedicatedCfg.errors.join(', '));
  assert.equal(dedicatedCfg.clientId, '123456789012-driveclient.apps.googleusercontent.com');

  console.log('PASS: Admin Drive OAuth is separated from student Google login.');
} finally {
  process.env = saved;
}
