# Content encryption rollout

This change encrypts new letters and generated replies at rest using AES-GCM with random nonces and a distinct HKDF-derived key from the existing BOTTLE_KEY_ENCRYPTION_SECRET. The authenticated context binds ciphertext to the bottle ID and message/reply field. This is server-side encryption, not end-to-end encryption: the service decrypts to generate a reply and deliver through LINE.

Before deploying, back up the production D1 database securely; verify the existing encryption secret is configured and retained; apply migration 0003 to the correct D1 database; test new and legacy pending bottles, retries and LINE delivery in a separate test environment. Do not change the encryption secret while any queued encrypted content or API keys need it. A key rotation scheme and secure key recovery plan are needed before rotating. Never store the secret in GitHub or a public document.

Legacy plaintext is not deleted or retroactively encrypted by this change. No retention or automatic deletion policy is imposed. Long-delayed pending letters must be retained until their scheduled delivery; decide sent/failed retention and user cancellation separately. Prior plaintext can remain in backups even after any later migration.

Important rollback constraint: older workers cannot read newly encrypted letters. Do not roll back to a pre-encryption worker after accepting new encrypted bottles; use a compatible forward fix or a separately tested recovery procedure. Do not deploy simply because the unit tests pass: D1 migration and delivery integration tests are required.

Decryption or stored-key encryption failures defer the bottle by one hour without consuming delivery attempts or clearing the API key. The worker logs only a fixed error code. Investigate and restore the correct key promptly; LINE's existing retry expiry still applies after a delivery has begun. SQLite-backed integration tests simulate D1 and mock all provider calls; real Cloudflare D1 and LINE delivery remain separate rollout checks.

## Private backup and deployment gate

Do not export production letter data into public GitHub Actions logs, artifacts or this repository. Export the existing database to a private, access-restricted local destination under the owner's control, encrypt the backup, and verify that it can be opened before migration. D1 Time Travel was verified available by the read-only production preflight but is not a substitute for an independently retained backup. Preserve the existing encryption secret; do not regenerate it. Confirm recovery arrangements and real LINE delivery separately. The maintenance token intentionally has Workers Scripts Read, not deploy permission. This PR does not change production or introduce a new database. The new test uses a local Cloudflare Worker and D1 with synthetic rows; all outbound provider requests are mocked, and unmatched requests are blocked.

## Preserve production configuration

The operator reported an encrypted independent backup and a successful in-memory restore/integrity check. No encrypted API key was present in that backup, so it did not establish the value or recoverability of the existing Worker secret. Do not treat a secret name or absence of ciphertext as proof of key recovery. Confirm secure recovery arrangements before accepting newly encrypted content. No backup contents, secret values, user identifiers or test credentials belong in the repository.

Before production changes, use a disposable local D1/test environment and an explicitly authorized test LINE recipient for real delivery. Do not route test messages to real queued recipients. Verify the current live application's delivery baseline separately. Compare the current production settings and bindings with the intended release; never deploy the placeholder configuration. Cloudflare documents that ordinary deploys preserve existing secrets, and --keep-vars preserves existing dashboard variables (unless intentionally overwritten by same-name variables in configuration). Use the existing production name, exact DB binding, assets, compatibility and cron configuration; do not change routes or other resources. Review the independent backup's recency before migration. A version preview alone is not an isolated database.

References: https://developers.cloudflare.com/workers/wrangler/commands/workers/ and https://developers.cloudflare.com/workers/configuration/secrets/

Do not run the initial key generation commands when updating an existing deployment. Do not roll back to a pre-encryption version after accepting encrypted content.
