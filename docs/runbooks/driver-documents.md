# Driver document storage

Migration 019 stores only file metadata and review revision counters in the application database. The original file is encrypted with AES-256-GCM before the API sends it to the private `driver-documents` Supabase bucket. The key is derived with a separate purpose from the existing session encryption key. Preserve that key across deployments and backups. Rotation requires a planned re-encryption operation.

## Setup

1. Apply the versioned application migrations with the existing separate migration database role (`pnpm db:migrate`).
2. As the Supabase database administrator, apply [storage-driver-documents.sql](../../apps/api/storage-driver-documents.sql). The SQL targets the existing `safarsathi` application schema and is repeatable for the dedicated bucket and policies. For other environments, adjust the application schema references to the configured schema.
3. Confirm the bucket is private, allowed content type is `application/octet-stream`, and the three authenticated object policies are present. The API uses the signed-in user's Supabase access token from the server-side session. No service-role key or new environment variable is required.
4. In an isolated managed environment, upload synthetic licence and RC files, confirm the pending driver can publish, and review from a separately authorised reviewer session. Verify unrelated users cannot access the file endpoint or storage object. Confirm that a driver photo is shown only to the owner, reviewer, and an eligible confirmed passenger, and that removal succeeds. Never use real identity documents for smoke tests.

## Review and privacy

Open Administration → Ride and vehicle operations. Licence and registration documents can be submitted without Aadhaar. Masked Aadhaar and profile photos are optional; the driver explicitly consents to each upload. The reviewer must check the evidence, including the official digitally signed QR or PDF signature if a masked Aadhaar is used. The existing review procedure still records licence, registration and insurance expiry; insurance is inspected separately. Uploading files does not approve the driver, change the ride publication gate or invalidate existing scheduled rides.

Identity documents are downloadable by their owner or an authorised reviewer; users can remove a file, and failed removals can be retried. Reviewers must remove unmasked or unnecessary identity files promptly. Files are retained until removed; the application makes no automatic deletion deadline claim. File type and size are validated and photos submitted through the UI are resized and re-encoded. There is no automated Aadhaar mask detection, malware scanning, facial recognition or government document validation. Treat downloaded files as untrusted and verify evidence manually. Do not copy them to personal devices or forward them.

## Legal review

Public policies describe existing functionality and the new document flow. The legal operator's formal name, service address, grievance officer, approved jurisdictions and documented retention schedule are still matters for the operator and counsel to confirm. The optional Aadhaar procedure requires appropriate offline-verification compliance; confirm the process before accepting this evidence. The policy changes introduce no new global sign-in, booking, pricing, location or community restrictions.
