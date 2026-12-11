"""Local configuration for both model roles and lab paths."""

import os
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parents[1]
DATASET_PATH = BACKEND_DIR / "data" / "golden_dataset_v2.json"
DATASET_VERSION = "2.1.0"
EVALUATION_VERSION = "2.1.0"
RESULTS_DIR = BACKEND_DIR / "results"
os.environ.setdefault("DEEPEVAL_TELEMETRY_OPT_OUT", "YES")


class ConfigError(ValueError):
    pass


@dataclass(frozen=True)
class ModelConfig:
    base_url: str
    api_key: str = field(repr=False)
    model: str


@dataclass(frozen=True)
class Settings:
    generator: ModelConfig
    judge: ModelConfig
    generator_thinking: str


def load_settings() -> Settings:
    load_dotenv(BACKEND_DIR / ".env")
    missing = [
        name
        for name in ("GENERATOR_API_KEY", "JUDGE_API_KEY", "JUDGE_BASE_URL")
        if not os.getenv(name, "").strip()
    ]
    if missing:
        raise ConfigError(f"Set the following values in backend/.env: {', '.join(missing)}.")

    generator = ModelConfig(
        os.getenv("GENERATOR_BASE_URL", "https://api.deepseek.com").strip(),
        os.environ["GENERATOR_API_KEY"].strip(),
        os.getenv("GENERATOR_MODEL", "deepseek-flash").strip(),
    )
    judge = ModelConfig(
        os.environ["JUDGE_BASE_URL"].strip(),
        os.environ["JUDGE_API_KEY"].strip(),
        os.getenv("JUDGE_MODEL", "gpt-4.1-mini").strip(),
    )
    for role, config in (("GENERATOR", generator), ("JUDGE", judge)):
        try:
            url = urlsplit(config.base_url)
        except ValueError:
            raise ConfigError(f"{role}_BASE_URL is invalid.") from None
        if url.scheme not in {"http", "https"} or not url.hostname:
            raise ConfigError(f"{role}_BASE_URL must be an HTTP or HTTPS URL.")
        if url.username or url.password or url.query or url.fragment:
            raise ConfigError(f"{role}_BASE_URL must contain only the provider base URL.")
        if not config.model:
            raise ConfigError(f"Set {role}_MODEL in backend/.env.")

    if urlsplit(judge.base_url).hostname == "your-resource.openai.azure.com":
        raise ConfigError("Replace YOUR-RESOURCE in JUDGE_BASE_URL.")
    thinking = os.getenv("GENERATOR_THINKING", "disabled").strip().lower()
    if thinking not in {"disabled", "enabled", "default"}:
        raise ConfigError("GENERATOR_THINKING must be disabled, enabled, or default.")
    return Settings(generator, judge, thinking)
