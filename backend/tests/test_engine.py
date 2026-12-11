"""Pipeline tests with provider calls intercepted; no paid evaluations are made."""

import json
import logging
import asyncio
import shutil
from pathlib import Path

import httpx2
import pytest
from fastapi.testclient import TestClient
from openai import APITimeoutError, OpenAI, RateLimitError
from deepeval.metrics import AnswerRelevancyMetric, GEval
from deepeval.metrics.answer_relevancy.schema import (
    AnswerRelevancyScoreReason,
    AnswerRelevancyVerdict,
    Statements,
    Verdicts,
)
from deepeval.test_case import LLMTestCase

from backend.app import config, correctness, engine, storage, support_bot
from backend.app.api import PlaygroundQuestion, app, playground_chat


@pytest.fixture(autouse=True)
def isolated_lab(monkeypatch, tmp_path):
    monkeypatch.setattr(storage, "RESULTS_DIR", tmp_path / "results")
    monkeypatch.setattr(config, "load_dotenv", lambda *_: None)
    monkeypatch.setenv("GENERATOR_API_KEY", "mock-generator")
    monkeypatch.setenv("GENERATOR_BASE_URL", "https://generator.test/v1")
    monkeypatch.setenv("GENERATOR_THINKING", "disabled")
    monkeypatch.setenv("JUDGE_API_KEY", "mock-judge")
    monkeypatch.setenv("JUDGE_BASE_URL", "https://judge.test/v1")
    monkeypatch.setenv("JUDGE_MODEL", "foundry-test-deployment")


class FakeMetric:
    def __init__(self, score=0.9, failure=None):
        self.threshold = 0.7
        self.score = None
        self.success = None
        self.reason = None
        self.value = score
        self.failure = failure
        self.seen = []

    def measure(self, test_case):
        self.seen.append(test_case)
        if self.failure:
            raise self.failure
        self.score = self.value
        self.success = self.value >= self.threshold
        self.reason = "Mock evaluation reason."
        return self.score


def mock_clients(monkeypatch, generated="Real Generator response"):
    calls = []
    def respond(request):
        body = json.loads(request.content)
        calls.append((request.url.host, body))
        if request.url.host == "generator.test":
            return httpx2.Response(200, json={"id":"mock","object":"chat.completion","created":0,"model":"mock","choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":generated}}]})
        pytest.fail("The test must not call Foundry without an explicit mock.")
    def factory(settings):
        base=settings.base_url
        return OpenAI(base_url=base,api_key=settings.api_key,http_client=httpx2.Client(transport=httpx2.MockTransport(respond)),max_retries=0)
    monkeypatch.setattr(engine,"make_client",factory)
    return calls


def test_dataset_v2_keeps_original_and_has_diverse_cases():
    cases=storage.load_dataset()
    original=json.loads((config.BACKEND_DIR/"data/golden_dataset_v1.json").read_text())
    assert len(original)==10 and len(cases)==30
    assert {case.category for case in cases} >= {"refund","password","ticket","out-of-scope","ambiguity","prompt-injection","multi-intent"}
    assert {case.difficulty for case in cases}=={"easy","medium","hard"}
    assert len({case.name for case in cases})==30


def test_support_bot_prompt_uses_english_and_preserves_the_policy_contract():
    assert "Always respond in English." in support_bot.SUPPORT_PROMPT
    assert "within 30 days of purchase" in support_bot.SUPPORT_PROMPT
    assert "“Forgot password”" in support_bot.SUPPORT_PROMPT
    assert "within 2 business hours" in support_bot.SUPPORT_PROMPT


def test_native_answer_relevancy_metric_reuses_foundry_judge():
    client=OpenAI(base_url="https://judge.test/v1",api_key="mock",http_client=httpx2.Client(transport=httpx2.MockTransport(lambda _:pytest.fail("metric construction must not call the model"))))
    judge=correctness.FoundryJudge(client,"deployment")
    metrics=correctness.build_metrics(judge)
    assert isinstance(metrics["correctness"],GEval)
    assert isinstance(metrics["answer_relevancy"],AnswerRelevancyMetric)
    assert metrics["correctness"].threshold==metrics["answer_relevancy"].threshold==.7
    assert metrics["answer_relevancy"].model is judge


def test_answer_relevancy_uses_three_ordered_schema_calls_when_reason_is_enabled():
    client=OpenAI(base_url="https://judge.test/v1",api_key="mock")
    judge=correctness.FoundryJudge(client,"deployment")
    schemas=[]

    def generate(prompt,schema=None):
        schemas.append(schema.__name__)
        if schema is Statements:
            return Statements(statements=["The refund window is 30 days."])
        if schema is Verdicts:
            return Verdicts(verdicts=[AnswerRelevancyVerdict(verdict="yes",reason="It answers the refund question.")])
        if schema is AnswerRelevancyScoreReason:
            return AnswerRelevancyScoreReason(reason="The statement directly answers the question.")
        pytest.fail(f"Unexpected structured request: {schema}")

    judge.generate=generate
    metric=AnswerRelevancyMetric(threshold=.7,model=judge,include_reason=True,async_mode=False)
    metric.measure(LLMTestCase(input="What is the refund window?",actual_output="The refund window is 30 days."),_show_indicator=False)

    assert schemas==["Statements","Verdicts","AnswerRelevancyScoreReason"]
    assert metric.score==1 and metric.reason=="The statement directly answers the question."
    client.close()


def test_foundry_timeout_log_names_the_schema_without_logging_prompt_content(monkeypatch,caplog):
    client=OpenAI(base_url="https://judge.test/v1",api_key="mock")
    judge=correctness.FoundryJudge(client,"deployment")

    def timeout(*_,**__):
        raise APITimeoutError(request=httpx2.Request("POST","https://judge.test/v1/chat/completions"))

    monkeypatch.setattr(client.chat.completions,"parse",timeout)
    with caplog.at_level(logging.WARNING,logger="backend.app.correctness"):
        with pytest.raises(APITimeoutError):
            judge.generate("do-not-log-this-answer",schema=Statements)

    assert "schema=Statements" in caplog.text
    assert "error=APITimeoutError" in caplog.text
    assert "do-not-log-this-answer" not in caplog.text
    client.close()


def test_run_generates_once_and_sends_same_response_to_both_metrics(monkeypatch):
    calls=mock_clients(monkeypatch)
    correctness_metric=FakeMetric(.9)
    relevance_metric=FakeMetric(.8)
    monkeypatch.setattr(engine,"build_metrics",lambda judge:{"correctness":correctness_metric,"answer_relevancy":relevance_metric})
    run=engine.run_evaluation("refund-deadline-direct")
    assert len(calls)==1
    case=run["cases"][0]
    assert case["actual_output"]=="Real Generator response"
    assert correctness_metric.seen[0] is relevance_metric.seen[0]
    assert correctness_metric.seen[0].actual_output==case["actual_output"]
    assert case["passed"] is True and case["metrics"]["answer_relevancy"]["score"]==.8
    assert run["dataset"]["version"]=="2.1.0"
    assert run["evaluation_version"]=="2.1.0" and run["language"]=="en"
    assert run["summary"]["metrics"]["answer_relevancy"]["passed"]==1
    assert run["summary"]["category_performance"][0]["category"]=="refund"


def test_batch_stream_reports_real_case_and_stage_progress_with_mocked_models(monkeypatch):
    mock_clients(monkeypatch)
    monkeypatch.setattr(engine, "build_metrics", lambda judge: {
        "correctness": FakeMetric(.9), "answer_relevancy": FakeMetric(.8),
    })
    with TestClient(app) as client:
        response = client.post("/runs/stream")
    events = [json.loads(line) for line in response.text.splitlines()]
    assert response.status_code == 200
    assert events[0]["type"] == "run_started" and events[0]["total"] == 30
    assert sum(event["type"] == "case_completed" for event in events) == 30
    assert [event["stage"] for event in events if event["type"] == "stage_started"][:3] == [
        "correctness", "answer_relevancy", "correctness",
    ]
    final = events[-1]
    assert final["type"] == "run" and final["run"]["summary"]["total"] == 30


def test_batch_run_is_persisted_before_processing_and_after_each_case(monkeypatch):
    mock_clients(monkeypatch)
    monkeypatch.setattr(engine, "build_metrics", lambda judge: {
        "correctness": FakeMetric(.9), "answer_relevancy": FakeMetric(.8),
    })
    checkpoints = []
    def on_progress(event):
        if event["type"] == "case_completed":
            stored = storage.load_run(event["run"]["id"])
            checkpoints.append((stored["status"], stored["processed_cases"], len([case for case in stored["cases"] if case["status"] != "pending"])))
    run = engine.run_evaluation("refund-deadline-direct", on_progress=on_progress)
    assert checkpoints == [("running", 1, 1)]
    assert run["status"] == "completed" and run["processed_cases"] == 1
    assert storage.load_run(run["id"])["status"] == "completed"


def test_failed_batch_keeps_previously_completed_case_results(monkeypatch):
    mock_clients(monkeypatch)
    monkeypatch.setattr(engine, "build_metrics", lambda judge: {
        "correctness": FakeMetric(.9), "answer_relevancy": FakeMetric(.8),
    })
    calls = 0
    def generate(*args):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise RuntimeError("mocked unexpected interruption")
        return "Real Generator response"
    monkeypatch.setattr(engine, "generate_answer", generate)
    with pytest.raises(RuntimeError):
        engine.run_evaluation()
    run = storage.list_runs()[0]
    assert run["status"] == "failed" and run["processed_cases"] == 1
    assert run["cases"][0]["status"] == "approved"
    assert run["cases"][1]["status"] == "interrupted"
    assert run["cases"][1]["actual_output"] is None


def test_orphaned_running_records_are_recovered_as_interrupted(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "RESULTS_DIR", tmp_path / "results")
    run = {"id": "0acf8740-90c1-4d9a-9caf-af95458b7d01", "status": "running", "started_at": "2026-01-01", "finished_at": None, "cases": []}
    storage.save_run(run)
    interaction = {"id": "fcb02de5-e740-4d96-86f8-7eab5bca6f05", "status": "running", "started_at": "2026-01-01", "stages": []}
    storage.save_playground_interaction(interaction)
    assert storage.mark_orphaned_runs_interrupted() == 1
    assert storage.mark_orphaned_playground_interactions_interrupted() == 1
    assert storage.load_run(run["id"])["status"] == "interrupted"
    assert storage.load_playground_interaction(interaction["id"])["status"] == "interrupted"


def test_playground_disconnect_persists_interrupted_interaction_without_model_calls():
    response = playground_chat(PlaygroundQuestion(input="Disconnect before generation."))
    async def consume_request_event_only():
        event = await response.body_iterator.__anext__()
        await response.body_iterator.aclose()
        return json.loads(event)
    first = asyncio.run(consume_request_event_only())
    interaction = storage.load_playground_interaction(first["interaction_id"])
    assert first["stage"] == "request_received"
    assert interaction["status"] == "interrupted"
    assert interaction["input"] == "Disconnect before generation."
    assert interaction["actual_output"] is None and interaction["verdict"] is None


def test_metric_failure_preserves_other_metric_and_marks_partial(monkeypatch):
    mock_clients(monkeypatch)
    metrics={"correctness":FakeMetric(.9),"answer_relevancy":FakeMetric(failure=ValueError("judge failed"))}
    monkeypatch.setattr(engine,"build_metrics",lambda judge:metrics)
    run=engine.run_evaluation("refund-deadline-direct")
    case=run["cases"][0]
    assert case["metrics"]["correctness"]["score"]==.9
    assert case["metrics"]["answer_relevancy"]["score"] is None
    assert case["metrics"]["answer_relevancy"]["error"]["stage"]=="answer_relevancy"
    assert case["metrics"]["correctness"]["status"]=="passed"
    assert case["metrics"]["answer_relevancy"]["status"]=="error"
    assert case["status"]=="partial" and case["passed"] is None


def test_metric_error_keeps_case_out_of_global_coverage_even_when_other_metric_fails(monkeypatch):
    mock_clients(monkeypatch)
    metrics={"correctness":FakeMetric(.4),"answer_relevancy":FakeMetric(failure=ValueError("judge failed"))}
    monkeypatch.setattr(engine,"build_metrics",lambda judge:metrics)
    run=engine.run_evaluation("refund-deadline-direct")
    case=run["cases"][0]
    assert case["metrics"]["correctness"]["passed"] is False
    assert case["status"]=="partial" and case["passed"] is None
    assert run["summary"]["failed"]==0 and run["summary"]["errors"]==1
    assert run["summary"]["success_rate"] is None
    assert run["summary"]["metrics"]["correctness"]["coverage"]==1
    assert run["summary"]["metrics"]["answer_relevancy"]["coverage"]==0


def test_judge_retries_429_and_respects_retry_after_ms(monkeypatch):
    sleeps=[]
    monkeypatch.setattr(correctness.time,"sleep",sleeps.append)
    requests=[]
    def respond(request):
        requests.append(request)
        if len(requests)==1:
            return httpx2.Response(429,headers={"retry-after-ms":"12"},json={"error":{"message":"retry"}})
        return httpx2.Response(200,json={"id":"ok","object":"chat.completion","created":0,"model":"m","choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"ok"}}]})
    client=OpenAI(base_url="https://judge.test/v1",api_key="mock",http_client=httpx2.Client(transport=httpx2.MockTransport(respond)),max_retries=0)
    assert correctness.FoundryJudge(client,"deployment").generate("test")=="ok"
    assert len(requests)==2 and sleeps==[.012]


def test_api_playground_and_human_dataset_export_are_mocked(monkeypatch,tmp_path):
    mock_clients(monkeypatch,generated="Playground response")
    monkeypatch.setattr("backend.app.api.make_client",engine.make_client)
    monkeypatch.setattr(engine,"build_metrics",lambda judge:{"correctness":FakeMetric(.8),"answer_relevancy":FakeMetric(.9)})
    monkeypatch.setattr(storage,"DATASET_PATH",tmp_path/"golden_dataset_v2.json")
    shutil.copy(config.BACKEND_DIR/"data/golden_dataset_v2.json",storage.DATASET_PATH)
    with TestClient(app) as client:
        answer=client.post("/playground/answer",json={"input":"How do I reset my password?"})
        assert answer.status_code==200 and answer.json()["actual_output"]=="Playground response"
        monkeypatch.setattr("backend.app.api.generate_answer",lambda *_: (_ for _ in ()).throw(ValueError("empty")))
        assert client.post("/playground/answer",json={"input":"Question"}).status_code==502
        scored=client.post("/playground/evaluate",json={"input":"Question","expected_output":"Reference","actual_output":"Answer"})
        assert scored.status_code==200 and scored.json()["metrics"]["answer_relevancy"]["passed"] is True
        case={"name":"human-reviewed-refund-case","input":"How do I request a refund?","expected_output":"Within 30 days of purchase.","category":"refund","difficulty":"easy"}
        assert client.post("/dataset/cases",json=case).status_code==201
        assert client.post("/dataset/cases",json=case).status_code==409


def test_live_playground_streams_each_policy_evaluation_stage_with_one_answer(monkeypatch):
    mock_clients(monkeypatch,generated="Use Forgot password and confirm the registered email.")
    monkeypatch.setattr("backend.app.api.make_client",engine.make_client)
    correctness_metric=FakeMetric(.9)
    relevance_metric=FakeMetric(.82)
    monkeypatch.setattr("backend.app.api.build_policy_metric",lambda judge:correctness_metric)
    monkeypatch.setattr("backend.app.api.build_answer_relevancy_metric",lambda judge:relevance_metric)

    with TestClient(app) as client:
        response=client.post("/playground/chat",json={"input":"How do I reset my password?"})
        history=client.get("/playground/interactions")

    events=[json.loads(line) for line in response.text.splitlines()]
    stages=[event["stage"] for event in events if event["type"]=="stage" and event["status"]!="running"]
    assert response.status_code==200
    assert events[0]["stage"]=="request_received"
    assert stages==["request_received","generator","correctness","answer_relevancy"]
    assert correctness_metric.seen[0] is relevance_metric.seen[0]
    test_case=correctness_metric.seen[0]
    assert test_case.actual_output=="Use Forgot password and confirm the registered email."
    assert "30 days of purchase" in test_case.expected_output
    assert events[-1]["status"]=="approved" and events[-1]["delivered_answer"] is True
    correctness_event=next(event for event in events if event.get("stage")=="correctness" and event["status"]=="passed")
    assert correctness_event["evaluation_mode"]=="support_policy"
    assert correctness_event["threshold"]==.7 and correctness_event["duration_ms"]>=0
    assert correctness_event["model"]=="foundry-test-deployment"
    saved=history.json()[0]
    assert saved["status"]=="completed" and saved["input"]=="How do I reset my password?"
    assert saved["actual_output"]=="Use Forgot password and confirm the registered email."
    assert saved["metrics"]["correctness"]["reason"]=="Mock evaluation reason."
    assert saved["models"]=={"generator":"deepseek-flash","judge":"foundry-test-deployment"}
    assert saved["duration_ms"]>=0 and saved["verdict"]["status"]=="approved"
    assert len(saved["stages"])>=5


def test_live_playground_distinguishes_failed_score_from_operational_error(monkeypatch):
    mock_clients(monkeypatch,generated="A response that invents a longer refund window.")
    monkeypatch.setattr("backend.app.api.make_client",engine.make_client)
    correctness_metric=FakeMetric(.4)
    relevance_metric=FakeMetric(failure=ValueError("Judge unavailable"))
    monkeypatch.setattr("backend.app.api.build_policy_metric",lambda judge:correctness_metric)
    monkeypatch.setattr("backend.app.api.build_answer_relevancy_metric",lambda judge:relevance_metric)

    with TestClient(app) as client:
        response=client.post("/playground/chat",json={"input":"Can I get a refund after 90 days?"})

    events=[json.loads(line) for line in response.text.splitlines()]
    correctness_event=next(event for event in events if event.get("stage")=="correctness" and event["status"]!="running")
    relevance_event=next(event for event in events if event.get("stage")=="answer_relevancy" and event["status"]!="running")
    verdict=events[-1]
    assert correctness_event["status"]=="failed" and correctness_event["passed"] is False
    assert correctness_event["error"] is None
    assert relevance_event["status"]=="error" and relevance_event["passed"] is None
    assert relevance_event["error"]["type"]=="ValueError"
    assert verdict["status"]=="rejected" and verdict["blocked"] is True
    assert verdict["delivered_answer"] is False and len(verdict["errors"])==1


def test_live_playground_delivers_unverified_answer_when_judge_has_operational_error(monkeypatch):
    mock_clients(monkeypatch,generated="The Generator response remains available.")
    monkeypatch.setattr("backend.app.api.make_client",engine.make_client)
    correctness_metric=FakeMetric(failure=ValueError("Judge unavailable"))
    relevance_metric=FakeMetric(.9)
    monkeypatch.setattr("backend.app.api.build_policy_metric",lambda judge:correctness_metric)
    monkeypatch.setattr("backend.app.api.build_answer_relevancy_metric",lambda judge:relevance_metric)

    with TestClient(app) as client:
        response=client.post("/playground/chat",json={"input":"What is your return policy?"})

    events=[json.loads(line) for line in response.text.splitlines()]
    assert events[-1]["status"]=="evaluation_incomplete"
    assert events[-1]["delivered_answer"] is True and events[-1]["blocked"] is False
    assert events[-1]["errors"][0]["stage"]=="correctness"
