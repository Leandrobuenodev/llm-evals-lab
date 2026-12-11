"""Load the Golden Dataset and JSON run history."""

import json
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import UUID

from pydantic import BaseModel, ConfigDict, TypeAdapter, field_validator

from .config import DATASET_PATH, DATASET_VERSION, RESULTS_DIR


class GoldenCase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    input: str
    expected_output: str
    category: str
    difficulty: str

    @field_validator("name", "input", "expected_output")
    @classmethod
    def require_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("This field cannot be empty.")
        return value

    @field_validator("difficulty")
    @classmethod
    def require_difficulty(cls, value: str) -> str:
        if value not in {"easy", "medium", "hard"}:
            raise ValueError("Difficulty must be easy, medium, or hard.")
        return value


def load_dataset(path: Path = DATASET_PATH) -> list[GoldenCase]:
    cases = TypeAdapter(list[GoldenCase]).validate_json(path.read_bytes())
    if not cases or len({case.name for case in cases}) != len(cases):
        raise ValueError("The dataset must contain at least one case, and all case names must be unique.")
    return cases


def save_run(run: dict) -> None:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    file = NamedTemporaryFile(
        mode="w", dir=RESULTS_DIR, encoding="utf-8", suffix=".tmp", delete=False,
    )
    temp_path = Path(file.name)
    try:
        with file:
            json.dump(run, file, ensure_ascii=False, indent=2, allow_nan=False)
            file.write("\n")
        temp_path.replace(RESULTS_DIR / f"{run['id']}.json")
    finally:
        temp_path.unlink(missing_ok=True)


def save_playground_interaction(interaction: dict) -> None:
    directory = RESULTS_DIR / "playground"
    directory.mkdir(parents=True, exist_ok=True)
    file = NamedTemporaryFile(mode="w", dir=directory, encoding="utf-8", suffix=".tmp", delete=False)
    temp_path = Path(file.name)
    try:
        with file:
            json.dump(interaction, file, ensure_ascii=False, indent=2, allow_nan=False)
            file.write("\n")
        temp_path.replace(directory / f"{interaction['id']}.json")
    finally:
        temp_path.unlink(missing_ok=True)


def list_playground_interactions() -> list[dict]:
    directory = RESULTS_DIR / "playground"
    if not directory.exists():
        return []
    interactions = [json.loads(path.read_text(encoding="utf-8")) for path in directory.glob("*.json")]
    return sorted(interactions, key=lambda item: (item.get("started_at", ""), item["id"]), reverse=True)


def load_playground_interaction(interaction_id: str) -> dict:
    try:
        identifier = UUID(interaction_id)
    except ValueError:
        raise FileNotFoundError("Playground interaction not found.") from None
    path = RESULTS_DIR / "playground" / f"{identifier}.json"
    return json.loads(path.read_text(encoding="utf-8"))


def mark_orphaned_runs_interrupted() -> int:
    """Recover in-flight records left by a prior backend process after a crash."""
    changed = 0
    if not RESULTS_DIR.exists():
        return changed
    now = datetime.now(timezone.utc).isoformat()
    for path in RESULTS_DIR.glob("*.json"):
        try:
            run = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if run.get("status") != "running":
            continue
        run.update(status="interrupted", finished_at=now, updated_at=now,
                   interruption_reason="Backend stopped before the run completed.", current_case=None, current_stage=None)
        save_run(run)
        changed += 1
    return changed


def mark_orphaned_playground_interactions_interrupted() -> int:
    directory = RESULTS_DIR / "playground"
    if not directory.exists():
        return 0
    now = datetime.now(timezone.utc).isoformat()
    changed = 0
    for path in directory.glob("*.json"):
        try:
            interaction = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if interaction.get("status") != "running":
            continue
        interaction.update(status="interrupted", updated_at=now, finished_at=now,
                           interruption_reason="Backend stopped before the interaction completed.")
        save_playground_interaction(interaction)
        changed += 1
    return changed


def append_golden_case(case: GoldenCase) -> int:
    cases = load_dataset(DATASET_PATH)
    if any(item.name == case.name for item in cases):
        raise ValueError("A case with this name already exists.")
    cases.append(case)
    file = NamedTemporaryFile(mode="w", dir=DATASET_PATH.parent, encoding="utf-8", suffix=".tmp", delete=False)
    temp_path = Path(file.name)
    try:
        with file:
            json.dump([item.model_dump() for item in cases], file, ensure_ascii=False, indent=2)
            file.write("\n")
        temp_path.replace(DATASET_PATH)
    finally:
        temp_path.unlink(missing_ok=True)
    return len(cases)


def run_overview(run: dict) -> dict:
    return {key: value for key, value in run.items() if key != "cases"}


def list_runs() -> list[dict]:
    runs = [
        json.loads(path.read_text(encoding="utf-8"))
        for path in RESULTS_DIR.glob("*.json")
    ]
    return sorted(runs, key=lambda run: (run.get("started_at") or run.get("finished_at") or "", run["id"]), reverse=True)


def load_run(selector: str) -> dict:
    if selector == "latest":
        runs = list_runs()
        if runs:
            return runs[0]
        raise FileNotFoundError("No evaluations have been saved.")
    try:
        run_id = UUID(selector)
    except ValueError:
        raise FileNotFoundError("Run not found.") from None
    return json.loads((RESULTS_DIR / f"{run_id}.json").read_text(encoding="utf-8"))
