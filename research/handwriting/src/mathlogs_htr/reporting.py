import argparse
import json
from pathlib import Path

from .evaluate import save
from .metrics import make_case, mark_text, read_mark


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--runs", type=Path, default=Path("runs"))
    p.add_argument("--output", type=Path, default=Path("evidence"))
    args = p.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    methods = {"no extra augmentation": "digits-original", "rotation + blur": "digits-augmented-cpu",
               "rotation + blur (MPS CNN)": "digits-augmented"}
    curves = {label: json.loads((args.runs / folder / "learning.json").read_text()) for label, folder in methods.items()}
    save(args.output / "learning-curves.json", curves)
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, axes = plt.subplots(1, 2, figsize=(9.3, 3.7), layout="constrained")
    for name, curve in curves.items():
        plot = [curve["epoch_history"][i] for i in range(len(curve["epoch_history"]))]
        x = [row["epoch"] for row in plot]
        axes[0].plot(x, [row["validation_loss"] for row in plot], label=name)
        axes[1].plot(x, [row["validation_exact_marks"] * 100 for row in plot], label=name)
    axes[0].set(ylabel="Validation CTC loss", xlabel="Epoch", title="Validation loss")
    axes[1].set(ylabel="Exact marks (%)", xlabel="Epoch", title="Greedy numerical accuracy")
    for axis in axes:
        axis.grid(alpha=.23)
    axes[0].legend(fontsize=7)
    fig.suptitle("Small digit-sequence model on synthetic font groups")
    fig.savefig(args.output / "digit-learning-curves.png", dpi=180, metadata={"Software": "MathLogs HTR"})
    plt.close(fig)

    failure_rows = {}
    for source in ["paddle-raw", "paddle-crop", "paddle-chain", "trocr-raw", "trocr-crop", "digits-raw", "segmented-raw"]:
        path = args.runs / f"{source}-predictions.json"
        if not path.exists():
            continue
        rows = [row for row in json.loads(path.read_text()) if row["split"] == "test"]
        issues = []
        for row in rows:
            guesses = row["hypotheses"]
            if row["kind"] == "mark":
                value = mark_text(row["label"])
                invalid = value is not None and not 0 <= value <= 20
                constrained = read_mark(guesses, 20)
                if invalid and constrained is not None:
                    issues.append({"id": row["id"], "case": "invalid reference admitted", "truth": row["label"],
                                   "raw_top1": guesses[0]["text"], "constrained": str(constrained)})
            elif make_case(row).cohort == "absent":
                issues.append({"id": row["id"], "case": "target absent", "truth": row["label"],
                               "raw_top1": guesses[0]["text"]})
        failure_rows[source] = issues
    save(args.output / "failure-cases.json", failure_rows)


if __name__ == "__main__":
    main()
