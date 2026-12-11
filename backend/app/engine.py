"""Generate → Judge → Analyze pipeline shared by the CLI and API."""

from datetime import datetime, timezone
from importlib.metadata import version
import logging
from time import perf_counter
from uuid import uuid4

from openai import APIStatusError, OpenAI, OpenAIError

from .config import DATASET_VERSION, EVALUATION_VERSION, ModelConfig, load_settings
from .correctness import RUBRIC, FoundryJudge, build_metrics, metrics_metadata
from .storage import load_dataset, run_overview, save_run
from .support_bot import generate_answer
from deepeval.test_case import LLMTestCase

logger = logging.getLogger(__name__)


class UnknownCase(ValueError):
    pass


def make_client(config: ModelConfig, retries: int = 0) -> OpenAI:
    return OpenAI(base_url=config.base_url, api_key=config.api_key, timeout=60, max_retries=retries)


def metric_error(error: Exception, stage: str) -> dict:
    return {
        "stage": stage,
        "type": type(error).__name__,
        "http_status": error.status_code if isinstance(error, APIStatusError) else None,
    }


def evaluate_metric(metric, test_case: LLMTestCase, key: str) -> dict:
    """Measure one metric and retain its operational duration and isolated error."""
    started = perf_counter()
    result = {"score": None, "passed": None, "reason": None, "threshold": metric.threshold,
              "status": "error", "error": None}
    try:
        score = metric.measure(test_case)
        reason = metric.reason
        if score is None or not 0 <= score <= 1 or metric.success is None or not reason or not reason.strip():
            raise ValueError("The evaluation result is outside the expected bounds.")
        result.update(score=score, passed=metric.success, reason=reason,
                      status="passed" if metric.success else "failed")
    except Exception as error:
        result["error"] = metric_error(error, key)
    result["duration_ms"] = round((perf_counter() - started) * 1000, 1)
    return result


def evaluate_with_metrics(metrics: dict, input_text: str, expected_output: str, actual_output: str) -> dict:
    test_case = LLMTestCase(input=input_text, expected_output=expected_output, actual_output=actual_output)
    results = {}
    for key, metric in metrics.items():
        result = evaluate_metric(metric, test_case, key)
        # Batch run files keep their established shape; the live Playground exposes durations.
        result.pop("duration_ms")
        results[key] = result
    return results


def evaluate_single_answer(input_text: str, expected_output: str, actual_output: str) -> dict:
    settings = load_settings()
    with make_client(settings.judge) as client:
        return evaluate_with_metrics(build_metrics(FoundryJudge(client, settings.judge.model)), input_text, expected_output, actual_output)


def summarize_metric(cases: list[dict], key: str) -> dict:
    values = [case.get("metrics", {}).get(key, {}) for case in cases]
    scores = [item["score"] for item in values if item.get("score") is not None]
    passed = sum(item.get("passed") is True for item in values)
    failed = sum(item.get("passed") is False for item in values)
    scored = passed + failed
    return {
        "passed": passed,
        "failed": failed,
        "errors": sum(item.get("error") is not None for item in values),
        "coverage": scored / len(cases) if cases else 0,
        "success_rate": passed / scored if scored else None,
        "average_score": sum(scores) / len(scores) if scores else None,
        "score_distribution": [
            {"score_range": list(band.score_range), "count": sum(
                item.get("score") is not None and band.score_range[0] / 10 <= item["score"] <= band.score_range[1] / 10
                for item in values
            )}
            for band in RUBRIC
        ],
    }


def summarize(cases: list[dict]) -> dict:
    passed = sum(case.get("passed") is True for case in cases)
    failed = sum(case.get("passed") is False for case in cases)
    scored = passed + failed
    correctness_scores = [case["score"] for case in cases if case.get("score") is not None]
    categories = {}
    for case in cases:
        categories.setdefault(case.get("category", "uncategorized"), []).append(case)
    return {
        "total": len(cases),
        "passed": passed,
        "failed": failed,
        "errors": sum(case.get("passed") is None and case.get("status") != "pending" for case in cases),
        "success_rate": passed / scored if scored else None,
        "score_distribution": [
            {"score_range": list(band.score_range), "count": sum(
                band.score_range[0] / 10 <= score <= band.score_range[1] / 10 for score in correctness_scores
            )}
            for band in RUBRIC
        ],
        "metrics": {key: summarize_metric(cases, key) for key in ("correctness", "answer_relevancy")},
        "category_performance": [
            {
                "category": category,
                "total": len(items),
                "passed": sum(item.get("passed") is True for item in items),
                "coverage": sum(item.get("passed") is not None for item in items) / len(items),
                "success_rate": (
                    sum(item.get("passed") is True for item in items) /
                    sum(item.get("passed") is not None for item in items)
                    if any(item.get("passed") is not None for item in items) else None
                ),
            }
            for category, items in sorted(categories.items())
        ],
    }


def run_evaluation(case_name: str | None = None, on_progress=None) -> dict:
    cases = load_dataset()
    if case_name is not None:
        cases = [case for case in cases if case.name == case_name]
        if not cases:
            raise UnknownCase(f"Caso inexistente no Golden Dataset: {case_name}")

    settings = load_settings()
    started_at = datetime.now(timezone.utc)
    timestamp = started_at.isoformat()
    placeholders = [
        {**case.model_dump(), "actual_output": None, "score": None, "passed": None,
         "reason": None, "error": None, "errors": None, "metrics": {}, "status": "pending"}
        for case in cases
    ]
    run = {
        "id": str(uuid4()),
        "status": "running",
        "started_at": timestamp,
        "finished_at": None,
        "updated_at": timestamp,
        "processed_cases": 0,
        "total_cases": len(cases),
        "current_case": None,
        "current_stage": None,
        "dataset": {"file": "golden_dataset_v2.json", "version": DATASET_VERSION, "selected_case": case_name},
        "evaluation_version": EVALUATION_VERSION,
        "language": "en",
        "generator": {"model": settings.generator.model, "thinking": settings.generator_thinking},
        "judge": {"deployment": settings.judge.model},
        "deepeval_version": version("deepeval"),
        "metric": metrics_metadata()["correctness"],
        "metrics": metrics_metadata(),
        "summary": summarize(placeholders),
        "cases": placeholders,
    }
    save_run(run)

    def progress(event: dict, persist: bool = False) -> None:
        if persist:
            run["updated_at"] = datetime.now(timezone.utc).isoformat()
            run["summary"] = summarize(run["cases"])
            save_run(run)
        logger.info("Batch evaluation event=%s case=%s stage=%s status=%s", event.get("type"), event.get("case_name"), event.get("stage"), event.get("status"))
        if on_progress:
            on_progress({**event, "run": run_overview(run)})

    progress({"type": "run_started", "total": len(cases), "started_at": timestamp}, persist=True)
    counts = {"approved": 0, "failed": 0, "errors": 0}
    active_index = None
    active_result = None
    try:
        with make_client(settings.generator) as generator, make_client(settings.judge) as judge_client:
            judge = FoundryJudge(judge_client, settings.judge.model)
            metrics = build_metrics(judge)
            for index, case in enumerate(cases, 1):
                active_index = index
                result = {**case.model_dump(), "actual_output": None, "score": None, "passed": None,
                          "reason": None, "error": None, "errors": None, "metrics": {}, "status": "error"}
                active_result = result
                run.update(current_case=case.name, current_stage="generator")
                progress({"type": "case_started", "index": index, "total": len(cases), "case_name": case.name, "stage": "generator"}, persist=True)
                try:
                    result["actual_output"] = generate_answer(
                        generator, settings.generator.model, case.input, settings.generator_thinking,
                    )
                except (OpenAIError, ValueError) as error:
                    result["error"] = metric_error(error, "generator")
                    result["errors"] = {"generator": result["error"]}
                    run["cases"][index - 1] = result
                    run["processed_cases"] = index
                    run.update(current_case=None, current_stage=None)
                    counts["errors"] += 1
                    progress({"type": "case_completed", "index": index, "total": len(cases), "case_name": case.name, "status": "error", "counts": counts.copy()}, persist=True)
                    active_index = active_result = None
                    continue
                result["status"] = "pending"
                run["cases"][index - 1] = result
                progress({"type": "generator_completed", "index": index, "case_name": case.name}, persist=True)
                test_case = LLMTestCase(input=case.input, expected_output=case.expected_output, actual_output=result["actual_output"])
                for key, metric in metrics.items():
                    run["current_stage"] = key
                    progress({"type": "stage_started", "index": index, "case_name": case.name, "stage": key}, persist=True)
                    metric_result = evaluate_metric(metric, test_case, key)
                    metric_result.pop("duration_ms", None)
                    result["metrics"][key] = metric_result
                    if key == "correctness":
                        result["score"], result["reason"] = metric_result["score"], metric_result["reason"]
                    run["cases"][index - 1] = result
                    progress({"type": "stage_completed", "index": index, "case_name": case.name, "stage": key, "status": metric_result["status"], "score": metric_result["score"], "error": metric_result["error"]})
                    progress({"type": "metric_checkpoint", "index": index, "case_name": case.name, "stage": key}, persist=True)
                correctness = result["metrics"]["correctness"]
                values = list(result["metrics"].values())
                has_failure = any(item["passed"] is False for item in values)
                errors = {key: item["error"] for key, item in result["metrics"].items() if item["error"]}
                has_error = bool(errors)
                has_result = any(item["score"] is not None for item in values)
                result.update(
                    score=correctness["score"], reason=correctness["reason"],
                    passed=None if has_error else (False if has_failure else True),
                    status="partial" if has_result and has_error else "failed" if has_failure else "error" if has_error else "approved",
                    errors=errors or None, error=correctness["error"],
                )
                run["cases"][index - 1] = result
                run["processed_cases"] = index
                outcome = "approved" if result["passed"] is True else "failed" if result["passed"] is False else "errors"
                counts[outcome] += 1
                run.update(current_case=None, current_stage=None)
                progress({"type": "case_completed", "index": index, "total": len(cases), "case_name": case.name, "status": result["status"], "counts": counts.copy()}, persist=True)
                active_index = active_result = None
            run.update(status="completed", finished_at=datetime.now(timezone.utc).isoformat(), current_case=None, current_stage=None)
            progress({"type": "run_completed", "run_id": run["id"], "summary": run["summary"]}, persist=True)
    except BaseException as error:
        if active_index is not None and active_result is not None:
            active_result["status"] = "interrupted"
            active_result["passed"] = None
            run["cases"][active_index - 1] = active_result
        run.update(status="interrupted" if isinstance(error, (KeyboardInterrupt, SystemExit, GeneratorExit)) else "failed",
                   finished_at=datetime.now(timezone.utc).isoformat())
        run["failure"] = {"type": type(error).__name__, "message": "Evaluation stopped before all cases completed."}
        progress({"type": "run_terminated", "status": run["status"], "run_id": run["id"]}, persist=True)
        raise
    return run
