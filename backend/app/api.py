"""Local API for running evaluations and browsing run history."""

import json
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from time import perf_counter
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from openai import OpenAIError
from pydantic import BaseModel, ConfigDict, Field

from .config import DATASET_VERSION, ConfigError, load_settings
from .correctness import FoundryJudge, build_answer_relevancy_metric, build_policy_metric
from .engine import UnknownCase, evaluate_metric, evaluate_single_answer, make_client, metric_error, run_evaluation
from .storage import (
    GoldenCase, append_golden_case, list_playground_interactions, list_runs, load_playground_interaction,
    load_run, mark_orphaned_playground_interactions_interrupted, mark_orphaned_runs_interrupted,
    run_overview, save_playground_interaction,
)
from .support_bot import SUPPORT_POLICY_REFERENCE, generate_answer
from deepeval.test_case import LLMTestCase

# Uvicorn installs the console handler; set the application loggers to INFO so
# Engine and FoundryJudge lifecycle records reach the same backend log as access logs.
for logger_name in ("backend.app.engine", "backend.app.correctness"):
    logging.getLogger(logger_name).setLevel(logging.INFO)


def recover_interrupted_work() -> None:
    runs = mark_orphaned_runs_interrupted()
    interactions = mark_orphaned_playground_interactions_interrupted()
    if runs or interactions:
        logging.getLogger(__name__).warning(
            "Recovered abandoned work: %s batch runs and %s Playground interactions marked interrupted.",
            runs, interactions,
        )


@asynccontextmanager
async def app_lifespan(_app):
    recover_interrupted_work()
    yield


app = FastAPI(title="LLM Evals Lab", lifespan=app_lifespan)


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case_name: str | None = Field(default=None, min_length=1)


class PlaygroundQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    input: str = Field(min_length=1, max_length=4000)


class PlaygroundEvaluation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    input: str = Field(min_length=1, max_length=4000)
    expected_output: str = Field(min_length=1, max_length=4000)
    actual_output: str = Field(min_length=1, max_length=8000)


def ndjson_event(event: dict) -> str:
    return json.dumps(event, ensure_ascii=False, separators=(",", ":")) + "\n"


class ExportCase(GoldenCase):
    pass


def find_run(selector: str) -> dict:
    try:
        return load_run(selector)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Run not found.") from None


@app.post("/runs", status_code=201)
def create_run(request: RunRequest | None = None) -> dict:
    try:
        return run_overview(run_evaluation(request.case_name if request else None))
    except UnknownCase as error:
        raise HTTPException(status_code=404, detail=str(error)) from None
    except ConfigError as error:
        raise HTTPException(status_code=503, detail=str(error)) from None


@app.post("/runs/stream")
def create_run_stream(request: RunRequest | None = None) -> StreamingResponse:
    """Run a batch and stream real case and metric stage events as NDJSON."""
    return StreamingResponse(_batch_event_stream(request), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def _batch_event_stream(request: RunRequest | None):
    from queue import Queue
    from threading import Thread

    events: Queue = Queue()
    finished = object()
    def execute():
        try:
            run = run_evaluation(request.case_name if request else None, on_progress=events.put)
            events.put({"type": "run", "run": run_overview(run), "cases": run["cases"]})
        except UnknownCase as error:
            events.put({"type": "error", "status": 404, "message": str(error)})
        except ConfigError as error:
            events.put({"type": "error", "status": 503, "message": str(error)})
        except Exception:
            logging.getLogger(__name__).exception("Batch evaluation failed unexpectedly")
            events.put({"type": "error", "status": 500, "message": "The batch evaluation failed."})
        finally:
            events.put(finished)
    Thread(target=execute, daemon=True).start()
    while True:
        event = events.get()
        if event is finished:
            break
        yield ndjson_event(event)


@app.post("/playground/answer")
def playground_answer(request: PlaygroundQuestion) -> dict:
    try:
        settings = load_settings()
        with make_client(settings.generator) as client:
            output = generate_answer(client, settings.generator.model, request.input, settings.generator_thinking)
        return {"input": request.input, "actual_output": output, "generator": settings.generator.model}
    except ConfigError as error:
        raise HTTPException(status_code=503, detail=str(error)) from None
    except OpenAIError as error:
        provider_status = getattr(error, "status_code", None)
        status = provider_status if provider_status in {408, 429, 500, 502, 503, 504} else 502
        raise HTTPException(status_code=status, detail=f"Generator request failed (HTTP {status}).") from None
    except ValueError:
        raise HTTPException(status_code=502, detail="Generator returned an unusable response.") from None


@app.post("/playground/evaluate")
def playground_evaluate(request: PlaygroundEvaluation) -> dict:
    try:
        return {"metrics": evaluate_single_answer(request.input, request.expected_output, request.actual_output)}
    except ConfigError as error:
        raise HTTPException(status_code=503, detail=str(error)) from None


@app.post("/playground/chat")
def playground_chat(request: PlaygroundQuestion) -> StreamingResponse:
    """Generate once, then stream the real policy and relevance evaluation stages."""

    def stream():
        started = perf_counter()
        now = datetime.now(timezone.utc).isoformat()
        interaction = {
            "id": str(uuid4()), "status": "running", "started_at": now, "updated_at": now,
            "finished_at": None, "duration_ms": None, "input": request.input,
            "expected_output": SUPPORT_POLICY_REFERENCE, "actual_output": None,
            "models": {}, "stages": [], "metrics": {}, "verdict": None, "errors": [],
        }
        save_playground_interaction(interaction)
        metrics_results: dict[str, dict] = {}
        def emit(event: dict) -> str:
            interaction["stages"].append(event)
            interaction["duration_ms"] = round((perf_counter() - started) * 1000, 1)
            interaction["updated_at"] = datetime.now(timezone.utc).isoformat()
            if event.get("type") == "stage" and event.get("stage") == "generator" and event.get("status") == "completed":
                interaction["actual_output"] = event.get("actual_output")
            elif event.get("type") == "stage" and event.get("stage") in {"correctness", "answer_relevancy"} and event.get("status") != "running":
                interaction["metrics"][event["stage"]] = {key: event.get(key) for key in ("score", "passed", "reason", "threshold", "status", "error", "duration_ms")}
            elif event.get("type") == "verdict":
                interaction["verdict"] = event
                interaction["status"] = "completed"
                interaction["finished_at"] = interaction["updated_at"]
                interaction["errors"] = event.get("errors", [])
            save_playground_interaction(interaction)
            return ndjson_event({**event, "interaction_id": interaction["id"]})

        def pipeline():
            yield emit({
                "type": "stage", "stage": "request_received", "status": "completed",
                "evaluation_mode": "support_policy",
            })

            try:
                settings = load_settings()
            except ConfigError as error:
                failure = {"stage": "configuration", "type": type(error).__name__, "http_status": None}
                interaction["status"] = "failed"
                interaction["errors"].append(failure)
                yield emit({"type": "stage", "stage": "generator", "status": "error", "error": failure})
                yield emit({
                    "type": "verdict", "status": "operational_error", "blocked": False,
                    "delivered_answer": False, "duration_ms": round((perf_counter() - started) * 1000, 1),
                    "errors": [failure],
                })
                return

            interaction["models"] = {"generator": settings.generator.model, "judge": settings.judge.model}
            save_playground_interaction(interaction)

            generator_started = perf_counter()
            yield emit({
                "type": "stage", "stage": "generator", "status": "running",
                "model": settings.generator.model,
            })
            try:
                with make_client(settings.generator) as client:
                    actual_output = generate_answer(
                        client, settings.generator.model, request.input, settings.generator_thinking,
                    )
            except (OpenAIError, ValueError, ConfigError) as error:
                failure = metric_error(error, "generator")
                interaction["errors"].append(failure)
                yield emit({
                    "type": "stage", "stage": "generator", "status": "error",
                    "model": settings.generator.model, "duration_ms": round((perf_counter() - generator_started) * 1000, 1),
                    "error": failure,
                })
                yield emit({
                    "type": "verdict", "status": "operational_error", "blocked": False,
                    "delivered_answer": False, "duration_ms": round((perf_counter() - started) * 1000, 1),
                    "errors": [failure],
                })
                return

            yield emit({
                "type": "stage", "stage": "generator", "status": "completed",
                "model": settings.generator.model, "actual_output": actual_output,
                "duration_ms": round((perf_counter() - generator_started) * 1000, 1),
            })

            test_case = LLMTestCase(
                input=request.input,
                expected_output=SUPPORT_POLICY_REFERENCE,
                actual_output=actual_output,
            )
            metric_builders = (
                ("correctness", build_policy_metric, "G-Eval", "Policy Compliance"),
                ("answer_relevancy", build_answer_relevancy_metric, "AnswerRelevancyMetric", "Answer Relevancy"),
            )
            try:
                with make_client(settings.judge) as client:
                    judge = FoundryJudge(client, settings.judge.model)
                    for key, builder, method, label in metric_builders:
                        yield emit({
                            "type": "stage", "stage": key, "status": "running",
                            "model": settings.judge.model, "method": method,
                            "label": label, "evaluation_mode": "support_policy",
                            "basis": "Support policies · no reference answer required",
                        })
                        try:
                            metric = builder(judge)
                            result = evaluate_metric(metric, test_case, key)
                        except Exception as error:
                            result = {
                                "score": None, "passed": None, "reason": None,
                                "threshold": 0.7, "status": "error",
                                "error": metric_error(error, key), "duration_ms": 0,
                            }
                        metrics_results[key] = result
                        yield emit({
                            "type": "stage", "stage": key, "status": result["status"],
                            "model": settings.judge.model, "method": method,
                            "label": label, "evaluation_mode": "support_policy",
                            "basis": "Support policies · no reference answer required",
                            **result,
                        })
            except Exception as error:
                # Client setup failures are operational errors for each metric, not failed scores.
                for key, _, method, label in metric_builders:
                    if key in metrics_results:
                        continue
                    failure = metric_error(error, key)
                    metrics_results[key] = {
                        "score": None, "passed": None, "reason": None, "threshold": 0.7,
                        "status": "error", "error": failure, "duration_ms": 0,
                    }
                    yield emit({
                        "type": "stage", "stage": key, "status": "error",
                        "model": settings.judge.model, "method": method, "label": label,
                        "evaluation_mode": "support_policy",
                        "basis": "Support policies · no reference answer required",
                        **metrics_results[key],
                    })

            failures = [key for key, result in metrics_results.items() if result.get("passed") is False]
            errors = [result["error"] for result in metrics_results.values() if result.get("error")]
            if failures:
                verdict = "rejected"
            elif errors or len(metrics_results) != len(metric_builders):
                verdict = "evaluation_incomplete"
            else:
                verdict = "approved"
            yield emit({
                "type": "verdict", "status": verdict,
                "blocked": verdict == "rejected", "delivered_answer": verdict != "rejected",
                "duration_ms": round((perf_counter() - started) * 1000, 1),
                "errors": errors,
            })

        try:
            yield from pipeline()
        except GeneratorExit:
            if interaction["status"] == "running":
                timestamp = datetime.now(timezone.utc).isoformat()
                interaction.update(status="interrupted", finished_at=timestamp, updated_at=timestamp,
                                   interruption_reason="Client disconnected before the interaction finished.",
                                   duration_ms=round((perf_counter() - started) * 1000, 1))
                save_playground_interaction(interaction)
            raise
        except Exception as error:
            if interaction["status"] == "running":
                timestamp = datetime.now(timezone.utc).isoformat()
                interaction.update(status="failed", finished_at=timestamp, updated_at=timestamp,
                                   failure={"type": type(error).__name__},
                                   duration_ms=round((perf_counter() - started) * 1000, 1))
                save_playground_interaction(interaction)
            logging.getLogger(__name__).exception("Playground interaction failed")
            raise
        finally:
            if interaction["status"] == "running":
                timestamp = datetime.now(timezone.utc).isoformat()
                interaction.update(status="interrupted", finished_at=timestamp, updated_at=timestamp,
                                   interruption_reason="Interaction stream closed before a verdict.",
                                   duration_ms=round((perf_counter() - started) * 1000, 1))
                save_playground_interaction(interaction)

    return StreamingResponse(
        stream(), media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/dataset/cases", status_code=201)
def export_case(request: ExportCase) -> dict:
    try:
        total = append_golden_case(request)
        return {"case": request.model_dump(), "version": DATASET_VERSION, "total": total}
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from None


@app.get("/runs")
def get_runs() -> list[dict]:
    return [run_overview(run) for run in list_runs()]


@app.get("/playground/interactions")
def get_playground_interactions() -> list[dict]:
    return list_playground_interactions()


@app.get("/playground/interactions/{interaction_id}")
def get_playground_interaction(interaction_id: str) -> dict:
    try:
        return load_playground_interaction(interaction_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Playground interaction not found.") from None


@app.get("/runs/{selector}")
def get_run(selector: str) -> dict:
    return run_overview(find_run(selector))


@app.get("/runs/{selector}/cases")
def get_cases(selector: str) -> list[dict]:
    return find_run(selector)["cases"]


@app.get("/runs/{selector}/cases/{case_name}")
def get_case(selector: str, case_name: str) -> dict:
    for case in find_run(selector)["cases"]:
        if case["name"] == case_name:
            return case
    raise HTTPException(status_code=404, detail="Case not found in this run.")
