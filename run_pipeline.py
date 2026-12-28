"""Run the daily pipeline once.

  python run_pipeline.py                     advance the business date by one day
  python run_pipeline.py --date 2011-10-14   run for a specific day
  python run_pipeline.py --retrain           retrain even if the current model is recent
"""

import argparse
import json
import sys
from datetime import date
from pathlib import Path

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--date", type=date.fromisoformat)
    parser.add_argument("--retrain", action="store_true", default=None)
    parser.add_argument("--trigger", default="manual", choices=["manual", "schedule"])
    parser.add_argument("--report", type=Path, help="write the execution report to this file as JSON")
    options = parser.parse_args()

    from stockout import pipeline

    result = pipeline.execute(options.date, options.trigger, options.retrain)
    if options.report:
        options.report.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(f"{result['status'].upper()} for {result['business_date']}" + (f": {result['message']}" if "message" in result else ""))
    sys.exit(0 if result["status"] == "success" else 1)
