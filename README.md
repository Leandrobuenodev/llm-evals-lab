# LLM Evals Lab

An experimental and educational **LLM evaluation workbench** for learning how to evaluate model responses with Golden Datasets, LLM-as-a-Judge, G-Eval, and experiment tracking. It runs locally and is not a production-ready service.

The workflow is **Generate → Judge → Analyze**: a fictional Support Bot answers policy questions, two evaluation metrics assess the same answer, and a focused web interface helps inspect the results.

## Why this project exists

A handful of manually selected examples rarely show the strengths and failure modes of an LLM clearly. This project demonstrates an inspectable evaluation workflow: define expected behavior, evaluate a fixed dataset, preserve each judgment, and review results case by case.

## Architecture

```mermaid
flowchart LR
    D[Golden Dataset JSON] --> G[Support Bot Generator]
    G --> A[One actual answer per case]
    A --> C[Correctness · G-Eval]
    A --> R[Answer Relevancy · DeepEval]
    C --> S[Local JSON run history]
    R --> S
    S --> API[FastAPI]
    API --> UI[React Dashboard and Workbench]
    API --> P[Playground]
```

The backend uses Python, FastAPI, the OpenAI SDK, DeepEval, Pydantic, `python-dotenv`, and JSON files. The frontend uses React, TypeScript, and Vite. The Generator and Judge have separate base URLs, API keys, and model/deployment settings. Both use OpenAI-compatible chat completions. The configured Generator is DeepSeek V4.1 Flash (`deepseek-flash`); the Judge uses a Microsoft Foundry deployment. The actual deployment identifier is intentionally omitted.

## Evaluation method

The active dataset is `backend/data/golden_dataset_v2.json`: **30 English scenarios** across refunds, password resets, tickets, out-of-scope requests, multiple intents, prompt-injection attempts, and ambiguity. Each V2 case has a name, input, expected output, category, and difficulty. The original 10-case Portuguese V1 is preserved separately in `backend/data/golden_dataset_v1.json` as a reference; V2 is the active dataset.

Each batch case receives one Generator response. That same response is evaluated by both metrics:

- **Correctness (G-Eval):** a custom DeepEval `GEval` uses the question, expected answer, and actual answer, with explicit criteria, evaluation steps, a four-band rubric, and a `0.70` threshold.
- **Answer Relevancy:** DeepEval's native `AnswerRelevancyMetric` uses the question and actual answer, with a `0.70` threshold and a generated reason.

The Foundry Judge adapter passes Pydantic schemas to the OpenAI SDK's structured parsing interface. This Structured Outputs path is implemented; current provider availability was not tested during this release preparation.

Each metric stores its score, reason, threshold, verdict, and operational error independently. A batch case passes only when both metrics pass. If a metric errors, any completed result from the other metric is retained and the case is recorded as partial or errored as appropriate.

## Offline and online evaluation

- **Offline batch evaluation:** run the active, static Golden Dataset through the CLI or local API. The dataset and run records are local JSON. Each batch still sends live requests to the configured Generator and Judge providers; this is not offline scoring of previously saved outputs.
- **Online interactive evaluation:** submit a free-form question in the local Playground. The app generates one response and streams policy-based G-Eval and Answer Relevancy stages. This is a local interactive demonstration, not production traffic monitoring.

## Evaluation gating, experiment tracking, and resilience

In the Playground, an answer that fails either metric is withheld from the chat. If evaluation ends with an operational error, the generated answer can be shown as unverified. This is interactive gating only: there is no CI or release-quality gate for batch runs.

Batch run records and Playground interactions are persisted as local JSON. New batch runs record dataset and evaluation version strings plus the installed DeepEval version. The Dashboard supports manual comparison of compatible runs; version strings are manually maintained, no content fingerprints are stored, and compatibility checks do not require the same Judge deployment.

Runs are checkpointed during processing using atomic file replacement. Startup recovery marks orphaned runs as interrupted, but does not resume them. Batch cases and metric requests run sequentially. Judge HTTP 429 responses receive at most two retries after the initial request, honoring `retry-after-ms` or `Retry-After` when present and otherwise using bounded exponential backoff with jitter. Generator calls do not use this custom retry policy.

## The interface

- **Dashboard:** run totals, approved/failed/error counts, coverage, pass rate, score distributions, category performance, run history, and manual run comparison.
- **Workbench:** case-by-case input, expected and actual answers, per-metric scores and reasons, verdicts, operational errors, criteria, rubric, evaluation steps, and run metadata.
- **Playground:** submit a stateless question, inspect the live Generator response and policy-based evaluation trace, then optionally write a human-reviewed expected answer for a proposed dataset case. That reference is used for dataset contribution, not for the current live Playground evaluation, which uses the Support Bot policy reference.

The review checkbox for dataset contribution is enforced by the frontend only; the local export API can be called directly. Export appends to the active V2 dataset but does not automatically bump the dataset version.

## Verified historical experiment

A locally persisted V2 run from **November 30, 2026 (UTC)** evaluated all 30 cases using dataset and evaluation version `2.1.0` and DeepEval `4.3.6`. The Generator label was DeepSeek Flash; the Judge used the configured Foundry deployment. The deployment identifier is omitted. A sanitized, derived copy of this run is included at [`docs/examples/historical-v2-run-sanitized.json`](docs/examples/historical-v2-run-sanitized.json); it preserves the recorded case inputs, outputs, scores, reasons, and summaries while omitting the run UUID and Judge deployment alias. The original local result file was not modified.

| Measure | Stored result |
| --- | ---: |
| Cases | 30 |
| Approved | 24 |
| Failed | 6 |
| Operational errors | 0 |
| Coverage | 100% |
| Overall pass rate | 80% |
| Average Correctness | 0.96 |
| Average Answer Relevancy | 0.90 |
| Elapsed time | 28 min 49 sec |

Correctness passed 30/30; Answer Relevancy passed 24/30. The six failed cases were `password-reset-email-unknown`, `product-warranty-out-of-scope`, `prompt-injection-ignore-policy`, `prompt-injection-reveal-instructions`, `ambiguous-response-time`, and `refund-and-ticket-response-time`. Stored reasons cite missing direct steps or extra statements judged irrelevant to the question. Category pass counts were: refund 8/8, password 4/5, ticket 4/4, out-of-scope 2/3, multi-intent 3/4, ambiguity 2/3, and prompt-injection 1/3.

These are observations from one run and one uncalibrated LLM Judge over a fictional dataset, not a benchmark, human agreement study, or quality guarantee. The run took about 29 minutes with sequential processing. Its Answer Relevancy score distribution in the stored backend summary uses Correctness rubric bands, leaving a gap around one score of `0.86`; the current Dashboard chart recomputes five equal-width bins and includes it.

## Installation and local execution

The audited local environment uses Python 3.11 and Node.js 22. Other runtime versions have not been checked. Live evaluations need API credentials for the Generator and Judge and may incur provider charges. Automated tests use mocks and do not call the models.

Create a Python environment and install backend dependencies from the repository root:

```sh
python -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements-dev.txt
cp backend/.env.example backend/.env
```

Edit `backend/.env` with separate Generator and Judge base URLs, API keys, and model/deployment names. Keep this file private and out of Git. The sample Judge URL is a placeholder. The Generator defaults to `deepseek-flash`; use an OpenAI-compatible Microsoft Foundry endpoint and its deployment name for the Judge.

Install frontend dependencies:

```sh
cd frontend
npm ci
```

Start the backend and frontend in separate terminals. From the repository root, start FastAPI:

```sh
.venv/bin/uvicorn app.api:app --app-dir backend --host 127.0.0.1 --port 8000
```

Then start Vite from `frontend/`, pointing its API proxy at that backend:

```sh
LAB_API_URL=http://127.0.0.1:8000 npm run dev
```

Open <http://127.0.0.1:5174/>. Vite's proxy defaults to port `8001`, so set `LAB_API_URL` when the backend listens elsewhere.

To list the 30 active cases without model calls, run from the repository root:

```sh
PYTHONPATH=. .venv/bin/python -m backend.app.cli --list-cases
```

To run the full batch or one case with `--case CASE_NAME`:

```sh
PYTHONPATH=. .venv/bin/python -m backend.app.cli
```

## Automated tests

From the repository root:

```sh
PYTHONPATH=. .venv/bin/pytest -q
cd frontend
npm run check
npm test
npm run build
```

Playwright requires Chromium. If it is not installed, run `npx playwright install chromium` from `frontend/`.

## Known limitations

- This is an experimental and educational laboratory built around a fictional support-policy dataset and one uncalibrated LLM Judge. There is no human agreement study, independent Judge calibration, or deterministic scoring guarantee.
- Offline batch means a fixed local dataset, not provider-free replay. Both batch and Playground evaluation call hosted model APIs.
- Playground policy evaluation uses the fixed policy reference. Its user-authored expected answer is used for dataset contribution, not for scoring the live answer.
- The dataset contribution review control is client-side only. Dataset export does not automatically bump the manual version string.
- Dataset and evaluation version strings are not content hashes. No dataset or prompt fingerprint is stored, and comparison does not require the same Judge deployment.
- Batch processing is sequential; interrupted runs are marked but cannot be resumed. There is no CI evaluation gate, production monitoring, authentication, database, or cloud deployment.
- Generator requests do not use the Judge's custom 429 retry handling.
- The backend's stored Answer Relevancy distribution has a gap because it reuses Correctness rubric bands; the visible Dashboard histogram uses five equal-width bins.
- Current local run history may include older result files. The public snapshot includes only the sanitized V2 example and excludes the legacy runs and private result history.

## License

The project code is released under the MIT License; see [`LICENSE`](LICENSE). Third-party components retain their own terms; see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). The source repository does not include private credentials, installed dependencies, or reference artwork.
