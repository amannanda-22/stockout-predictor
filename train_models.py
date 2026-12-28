"""Evaluate and train the forecasting models. Writes everything to artifacts/.

  python train_models.py                 walk-forward evaluation, then the final model (about 2 minutes)
  python train_models.py --no-prophet    skip the Prophet baseline
  python train_models.py --ablation      also re-run the feature-selection test
"""

import argparse

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--no-prophet", action="store_true")
    parser.add_argument("--ablation", action="store_true")
    parser.add_argument("--workers", type=int, default=4, help="processes used to fit Prophet")
    options = parser.parse_args()

    from stockout import training

    training.run(not options.no_prophet, options.ablation, options.workers)
