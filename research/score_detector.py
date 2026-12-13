"""Score the held-out species-specific checkpoint against expert boxes."""
import argparse
import json
from collections import defaultdict
from pathlib import Path

from train_plant_detector import PLANT_CLASSES, load_manifest
from evaluate import confusion, paired_errors, ratio
from vision import StationVision


def iou(a, b):
    shared = (max(0, min(a[2], b[2]) - max(a[0], b[0])) *
              max(0, min(a[3], b[3]) - max(a[1], b[1])))
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - shared
    return shared / union if union > 0 else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("weights", type=Path)
    parser.add_argument("--threshold", type=float, default=0.65)
    args = parser.parse_args()
    if not 0 < args.threshold <= 1:
        parser.error("Confidence threshold must be between 0 and 1")
    images = load_manifest(args.manifest)["test"]
    detector = StationVision(args.weights, threshold=args.threshold, detect_people=False)
    from PIL import Image

    classification = []
    leaf_errors = []
    totals = defaultdict(lambda: [0, 0, 0])
    for frame in images:
        with Image.open(frame["path"]) as image:
            _, result = detector.run(image)
        for label in PLANT_CLASSES[1:]:
            expected = [[obj["bbox"][0] * 640, obj["bbox"][1] * 480, obj["bbox"][2] * 640, obj["bbox"][3] * 480]
                        for obj in frame["objects"] if obj["label"] == label]
            predicted = sorted((obj for obj in result["detections"] if obj["label"] == label),
                               key=lambda obj: obj["confidence"], reverse=True)
            classification.append({"task": label, "expected": "present" if expected else "absent",
                                   "predicted": "present" if predicted else "absent"})
            for obj in predicted:
                overlaps = [iou(box, obj["bbox"]) for box in expected]
                best = max(overlaps, default=0)
                if best >= 0.5:
                    del expected[overlaps.index(best)]
                    totals[label][0] += 1
                else:
                    totals[label][1] += 1
            totals[label][2] += len(expected)
        visible_leaves = ("healthy_leaf", "discolored_leaf")
        leaf_errors.append({"station": frame.get("station", "all"), "metric": "visible_leaf_count", "unit": "leaves",
                            "measured": sum(obj["label"] in visible_leaves for obj in result["detections"]),
                            "reference": sum(obj["label"] in visible_leaves for obj in frame["objects"])})

    print(json.dumps({
        "model": detector.version, "frames": len(images), "threshold": args.threshold,
        "image_level": confusion(classification),
        "box_level_at_iou_0_5": {label: {
            "true_positives": tp, "false_positives": fp, "false_negatives": fn,
            "precision": ratio(tp, tp + fp), "recall": ratio(tp, tp + fn), "f1": ratio(2 * tp, 2 * tp + fp + fn),
        } for label, (tp, fp, fn) in sorted(totals.items())},
        "leaf_count_error": paired_errors(leaf_errors),
    }, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
