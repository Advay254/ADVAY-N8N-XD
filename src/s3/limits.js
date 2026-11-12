'use strict';

// The hard ceilings for S3 storage. The admin can choose any value up to these
// in the dashboard, never above them. They exist so the feature stays inside the
// free tiers of the common S3 providers (Cloudflare R2, Backblaze B2 and others
// give about 10 GB free) and so a mistake in the dashboard cannot fill a bucket.
// To change a ceiling, change it here and redeploy; the dashboard cannot.

module.exports = Object.freeze({
  HARD_MAX_FILE_MB:   25,      // largest single file sent to S3 (bigger files keep the normal 7 minute local link)
  DEFAULT_FILE_MB:    10,
  HARD_MAX_DAYS:      30,      // longest a file stays in S3 before the gateway deletes it
  DEFAULT_DAYS:       7,
  HARD_MAX_TOTAL_MB:  5000,    // most the gateway keeps in S3 at once; when it is full, new files use the local link
  DEFAULT_TOTAL_MB:   1000,
  PRESIGN_SECONDS:    300,     // a download link made for one request is valid this long
  REQUEST_TIMEOUT_MS: 60_000,
  SWEEP_EVERY_MS:     5 * 60_000,
  SWEEP_BATCH:        200,
});
