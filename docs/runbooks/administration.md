# Administration rollout

Run the repository migration command on a backed-up staging database first. Version 029 uses PostgreSQL 15+ security-invoker views. Confirm runtime access with the staging database role, including updates to communities. Keep both the invitation secret and document encryption secret stable outside git. Membership proof encryption derives a separate key from the invitation secret. Plan re-encryption before any key rotation.

## Community access

Direct managed applications require a membership code or a JPEG/PNG image. Existing invitation codes still admit members without a separate application. Review proof only for membership purposes. The server audits reads, retains proof during suspension and deletes it when the membership row is deleted. Restrict upload guidance to community-specific evidence. Verify retention, access and deletion procedures before real document intake.

Remove access suspends a member and preserves the audit trail. Restore access reverses it. A platform owner can open an election after reviewing requests in Conversation, close it and explicitly appoint an approved successor. Requests appear in the directory for 30 days or until a new poll opens. Votes never transfer ownership automatically.

## Payment reconciliation

Historical receipts retain their original payee. On first payment verification, the database snapshots approved groups with an owner and the current beneficiaries. Only completed driver trips and completed passenger bookings on completed trips count, based on departure in the 30 days before payment. The snapshot does not change after transfers, later rides or membership changes. No eligible groups means no community allocation.

For each group, weight = (direct rides + shared rides / number of groups) / total rides. General rides and rides in groups no longer eligible are shared. With zero rides use equal weights. Round cumulative shares in UUID order to preserve every paise after refunds. For 90% direct rides and 10% General across ten groups the main group gets ₹27.30. If the remaining 10% are direct rides in other groups, the main group gets ₹27 and the other ₹3 follows those rides.

Monthly reports use payment date in India time. The payable balance uses 10% of cumulative net receipts per community and beneficiary rounded down to whole paise, less gross payouts already recorded. Monthly figures are estimates. An owner supplies the estimated withholding rate per community. Confirm the actual deduction independently for each beneficiary. Check negative balances after refunds. Reveal bank details only for an intended payout. Transfer separately, then record gross, actual withholding and reference. The app does not send funds.

## Optional comparison

The default Docker build includes the screening worker and a blank-image smoke test. The `standard` target omits the model. Build the screening image for staging with `docker build --target screening -t safar-screening .`. This target has not been built locally. For an isolated staging trial, provision a Python environment with Pillow, numpy, pytesseract, face_recognition and its dlib and model dependencies, with Tesseract and English data available on PATH. Set SCREENING_PYTHON to the absolute interpreter path. Restrict worker resource usage and temporary file access. Do not enable for real identities until consent, data handling, model licensing, error rates and review procedures are validated.

Drivers opt in after both uploads. The API initiates a background task using the current document session. There is no durable job queue. After interruption the driver can retry a checking job after three minutes. Worker errors, PDFs and missing dependencies require manual comparison. Two OCR layouts check the labelled holder field against the entered licence name. At least one exact token match must have minimum word confidence 85 and conflicting holder lines require review. The provisional face distance cutoff is 0.44. These thresholds need calibration on representative consented data. Only a successful comparison for the current revision queues a Stage 1 notification. An active subscription is required for background browser push. The application remains pending for a platform owner even when both checks pass. No liveness or document authenticity check is performed. Reviewers must inspect originals, record expiry dates and confirm approval themselves.

## Route validation

The Valhalla and Geoapify drive adapters score returned alternatives by ETA plus 12 seconds per kilometre and a penalty for endpoint displacement. Short preference prioritizes distance. Existing border checks remain in force. Validate current tiles against representative Pune trips in both directions, with identical coordinates and travel mode, before judging distance error or route similarity. There is no live Google traffic input to this score.

Valhalla additionally penalizes U-turns and rejects discrepancies between geometry and reported distance. In balanced mode, alternatives within 1.5% of the best score, capped at 45 seconds, favor the shorter path. Cache keys distinguish traffic modes and six-decimal coordinates. Fallback results stay in memory for at most one minute. Set ROUTING_PROVIDER explicitly for the desired provisioned provider. The default remains Geoapify.

Run `node --import tsx scripts/route-comparison.ts samples.json` on permitted reference paths. Input is an array of objects with label, reference and actual fields. Each path object contains metres and line, an ordered array of longitude-latitude pairs. The script checks endpoints, reports absolute percentage error and estimates ordered overlap within 35 metres using up to 1,000 samples each way. Parallel roads within that radius can count as matches. Compare repeated requests with cold caches as well as reference paths.
