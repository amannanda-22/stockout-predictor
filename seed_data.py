"""Fill an empty database with the demonstration data.

  python seed_data.py              start the replay a few days in, so forecasts can already be scored
  python seed_data.py --days 0     start on the first replay day
"""

import argparse
import sys
from datetime import timedelta

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--days", type=int, default=9, help="how many days of the replay to run")
    options = parser.parse_args()

    from stockout import config, pipeline

    for offset in range(options.days + 1):
        result = pipeline.execute(config.REPLAY_START + timedelta(days=offset), trigger="seed")
        if result["status"] != "success":
            sys.exit(f"Seeding failed: {result['message']}")
    print(f"Seeded up to business date {result['business_date']}")
