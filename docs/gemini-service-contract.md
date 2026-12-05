# Gemini service contract

## Web and native request paths

The assistant, summary, refinement, comprehensive analysis, OCR, and API-key validation use the Express `/api/gemini/*` gateway. Web builds use same-origin requests when served by the backend, or `VITE_BACKEND_URL` when the frontend and API are deployed separately. Android APK/AAB builds require `VITE_BACKEND_URL` to be set to the HTTPS origin of the deployed backend; release builds read it from the GitHub Actions secret with the same name.

The app loads the active workspace's keys from `ai-resources.json` in Google Drive (or the local cache for a local workspace) and sends them with each Gemini request. Web and Android clients must use the backend; they never execute Gemini directly or fall back to a device-local scheduler. The backend uses the supplied request keys and does not fall back to `GEMINI_API_KEYS` or `GEMINI_API_KEY` environment variables. Task-specific prompts and response handling remain separate, while key validation, project selection, quota scheduling, and provider failover share the same backend implementation. OCR reuses one request context across all PDF batches. A network connection, a reachable backend, and at least one key in **Tài nguyên AI** are required.

## Key-sharing and privacy warning

`ai-resources.json` contains API keys as readable plain text. Anyone who can read the shared Drive folder may retrieve and use them outside the app. The app also sends the selected keys to the backend over HTTPS for each Gemini request; the backend uses them in memory and must not log or persist request keys. Hiding key values in the UI is not a security boundary. Restrict keys in Google AI Studio/Google Cloud, set quota and billing limits, monitor usage, and rotate or revoke keys when access should end. Do not reuse these keys for other services.

Only the workspace admin is offered key-editing controls in the app. This is a UI restriction, not server-enforced authorization: a folder reader can obtain the file contents.

The old `stk_gemini_api_keys_pool` entry is cleared from secure storage, Preferences, and localStorage on startup.

## Models and quota behavior

| Task | Model |
|---|---|
| OCR/digitization | `gemini-3.5-flash-lite` |
| Assistant, summary, refinement | `gemini-3.5-flash-lite` |
| Comprehensive analysis | `gemini-4-hydrogen` |

The backend reuses an in-memory RPM scheduler for each normalized workspace key pool: `gemini-3.5-flash-lite` is limited to 15 requests per minute per key, and `gemini-4-hydrogen` to 5. There is no locally estimated daily quota counter. A key is skipped for the current request only after Gemini explicitly identifies an RPD/daily limit; the request reports daily quota exhaustion only after every configured key returns that daily-limit error. Generic 429/rate-limit responses are treated as temporary rate limits, not proof of RPD exhaustion. Scheduler wait timeouts indicate local RPM pressure and are reported separately from Google API errors. The in-memory scheduler is not shared across multiple backend processes or replicas.

The backend admission queue allows up to six active Gemini requests and twelve waiting requests per verified Firebase UID (or client IP when no valid UID is available). Waiting requests are cancelled if the client disconnects and time out after two minutes; a full or expired queue returns HTTP 429. The shared client scheduler also caps a key pool at six active requests in total and three per key, independently of its RPM window.

## Health assistant context and medical sources

The health assistant sends the current question, the selected member's recent health summary, and at most the latest ten chat messages to Gemini. Conversation history stays in the current app session and is cleared when the selected member, workspace, or signed-in account changes; it is not persisted as chat history.

External research is a separate Google Search grounding request. It receives only a sanitized version of the current question, not the member profile or prior conversation. The final answer request receives the chat context and, when available, a short research summary. Research is used only when every returned web citation is HTTPS and belongs to an approved medical domain (WHO, Vietnam's Ministry of Health, CDC, NHS, MedlinePlus/PubMed/NCBI, FDA, EMA, NCI, Mayo Clinic, Cleveland Clinic, or American Heart Association). If sources do not pass validation, they are omitted and the assistant must not claim external verification.

The assistant is limited to health topics, must not make definitive diagnoses or prescribe/change individual medication, and should direct urgent cases to emergency services (115 in Vietnam). AI guidance and the cited material are informational and do not replace care from a clinician.

## OCR and multi-page PDFs

The client saves the original document to the connected workspace (or to app-private storage in offline-first native mode), then sends OCR requests through the shared backend gateway. The file-prefetch limit varies by platform and configured key count (3–6 files on web and 4–10 on native), with a 48 MiB web or 80 MiB native aggregate input-size budget; subject matching, timeline merge, and profile save remain ordered through the upload queue. Whole-file PDF OCR uses one request. When a PDF is split into page batches, up to six batches can run concurrently across the configured keys, subject to the shared six-request cap; more keys than available request slots are not all active at once. PDFs may contain up to 60 pages. Batch results are merged in page order with de-duplicated diagnoses, medications, metrics, and page-level text indexes. The merged result is stored as one timeline event per source file.

After the entire upload/OCR queue finishes (never after each individual file), each changed member profile is normalized and deduplicated, then summarized with `gemini-3.5-flash-lite`; the summary, `summary.narrativeUpdatedAt`, and top-level `dataUpdatedAt` are saved to the profile JSON before any optional four-layer analysis. `updatedAt` tracks any JSON write, while `dataUpdatedAt` advances only when summary-source clinical data changes; saving a summary or analysis alone does not make the summary stale. Freshness requires `summary.narrativeUpdatedAt >= dataUpdatedAt` (or the latest known clinical-data timestamp for legacy profiles). Summary generation excludes the previous AI narrative from its own input. Concurrent clinical edits detected during save advance `dataUpdatedAt` and cause regeneration. Four-layer analysis checks these timestamps itself as well as in the UI flow, and refuses to run on a missing or stale summary.

Four-layer prompts require evidence-linked findings, distinguish pending/review items from urgent alerts, and prohibit invented deadlines or unsupported causal claims. Gemini 4 and 3.8 models run analysis with `ThinkingLevel.HIGH`; models without the supported thinking configuration do not receive that setting. Invalid or incomplete analysis responses are surfaced as errors instead of being replaced with reassuring defaults.

Metric normalization reads rows in page order, keeps primary and converted values distinct, canonicalizes metric keys, and deduplicates each event by key. Conflicting glucose rows prefer an explicitly labeled fasting result and are flagged with a review note; eAG remains separate from fasting glucose. Urine dipstick blood, sediment RBC, and epithelial subtypes remain separate measurements. Appointment dates (`nextFollowUp`) are distinct from expected result dates (`expectedResultDate`); linked processed OCR indexes may restore explicitly labeled missing vitals or dates, but a calendar date must be directly attached to an appointment label in the same clause and strictly later than its event date. Same-day or earlier follow-up dates are removed and flagged for review. A day/month appointment without a year can use the document issue date (or event date) to infer the next future occurrence; no year is inferred without that reference. Conditional advice such as “return if symptoms worsen,” the event date, and the document issue date are not follow-up appointments. Genuine conflicting appointment dates remain flagged for review. Unit-converted transient metric spikes are flagged without changing source values. Equivalent diagnoses are deduplicated, while pending clinical results are carried into both `clinicalPendingItems` and the summary narrative. Source ownership, processing status, and page progress remain explicit during profile normalization.

If OCR identifies a subject, the client performs the configured member-matching flow before saving. If the subject name is missing or does not match, the user can manually select an existing member or create a new member. The original remains unresolved until saving succeeds. A batch failure is surfaced explicitly and the original remains available for retry/manual entry.

Native builds retain local workspace/profile metadata and original document bytes in app-private storage. Local-only data is not uploaded or merged automatically; after connecting Drive, the user can explicitly confirm a one-way copy. Browser-selected files still waiting in the upload queue are not persisted.

OCR and analysis output is model-generated and may be inaccurate; it is not a diagnosis or substitute for clinical judgment. Missing or invalid analysis data must remain an explicit error/unknown state, never a success-shaped “healthy” default.

## Raw-document deduplication and retention

The app treats matching SHA-256 fingerprints of the processed upload bytes as exact duplicates; a matching filename or file size alone is never sufficient. For later uploads, it may compare complete page-level OCR text indexes when both sources are processed, linked to timeline data, within the 120,000-character index limit, and tied to the same recognized member. The indexed page count must match the source page count, and reported OCR progress must cover all pages. OCR containment requires at least 98% document shingle coverage, 94% coverage on every page, and complete normalized token coverage—including result values and identifiers. Before cleanup or skipping an upload, structured event evidence must also agree: event date and title must be compatible, and every available diagnosis, metric result, and medication detail from the contained event must be present in the retained event. A mismatch or missing required layer means both raw documents are retained. Similarity between extracted events alone never authorizes skipping an upload or deleting a raw file.

When an incoming document is confidently contained by an existing source, its OCR-derived event data and provenance are merged into the health-profile JSON before the incoming raw is skipped. When the incoming document contains an existing source, the more complete incoming raw is retained and old subset raws are eligible for cleanup only after profile persistence succeeds. Exact duplicate cleanup follows the same persistence gate. Cleanup moves redundant Drive files to the recoverable Trash, records source contributions and `rawDeletedAt`, and attempts restoration if saving the post-trash metadata fails. A pending/offline profile save prevents cleanup. No raw file is permanently deleted by this workflow.

There is no age-based expiration for original documents. Processed originals remain stored regardless of age unless a user explicitly deletes them or a separate exact-duplicate/containment cleanup identifies a redundant copy.

Page indexes are generated from Gemini's returned page transcription and stored in profile JSON; they are not independently verified OCR. They contain sensitive document text, so shared-folder access also exposes that text to folder readers. Index size limits and conservative matching intentionally prefer retaining an uncertain raw over discarding source material.
