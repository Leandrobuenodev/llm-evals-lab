"""Run the same evaluation engine used by the API from the terminal."""

import argparse

from .config import RESULTS_DIR, ConfigError
from .engine import UnknownCase, run_evaluation
from .storage import load_dataset


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the Golden Dataset with G-Eval and Answer Relevancy.")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--case", help="Run only the case with this name.")
    selection.add_argument("--list-cases", action="store_true", help="List cases without calling the models.")
    args = parser.parse_args()

    if args.list_cases:
        for case in load_dataset():
            print(case.name)
        return 0

    try:
        run = run_evaluation(args.case)
    except (ConfigError, UnknownCase) as error:
        parser.error(str(error))

    for case in run["cases"]:
        if error := case["error"]:
            status = f"HTTP {error['http_status']}" if error["http_status"] else error["type"]
            print(f"{case['name']}: error at {error['stage']} ({status})")
        else:
            outcome = "passed" if case["passed"] else "failed"
            print(f"{case['name']}: {outcome}, score {case['score']:.2f}")

    summary = run["summary"]
    print(f"Passed: {summary['passed']} | Failed: {summary['failed']} | Errors: {summary['errors']}")
    print(f"Run saved to {RESULTS_DIR / (run['id'] + '.json')}")
    return 1 if summary["errors"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
