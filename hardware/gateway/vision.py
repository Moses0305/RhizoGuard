"""Local vision inference for station frames. Boxes use the dashboard's 640x480 space."""
from hashlib import sha256
from pathlib import Path

PLANT_CLASSES = (
    "__background__", "healthy_leaf", "discolored_leaf", "canopy_thinning",
    "broken_branch", "trunk_root_damage",
)
CATEGORIES = {
    "healthy_leaf": "LEAF",
    "discolored_leaf": "LEAF_DISCOLORATION",
    "canopy_thinning": "LEAF_LOSS",
    "broken_branch": "BRANCH_DAMAGE",
    "trunk_root_damage": "TRUNK_ROOT_DAMAGE",
}
CONDITIONS = {
    "healthy_leaf": "HEALTHY",
    "discolored_leaf": "LEAF_DISCOLORATION",
    "canopy_thinning": "LEAF_LOSS",
    "broken_branch": "PHYSICAL_DAMAGE",
    "trunk_root_damage": "PHYSICAL_DAMAGE",
}


class StationVision:
    def __init__(self, plant_weights=None, threshold=0.65, zone=(0, 0, 1, 1), detect_people=True):
        import torch
        from torchvision.models.detection import ssdlite320_mobilenet_v3_large, SSDLite320_MobileNet_V3_Large_Weights
        from torchvision.transforms.functional import pil_to_tensor

        self.threshold = threshold
        self.zone = zone
        self.torch = torch
        self.tensor = pil_to_tensor
        self.people = None
        self.plant = None
        self.version = "unassessed"
        if detect_people:
            weights = SSDLite320_MobileNet_V3_Large_Weights.DEFAULT
            self.people_labels = weights.meta["categories"]
            self.people = ssdlite320_mobilenet_v3_large(weights=weights).eval()
            self.version = "torchvision-ssdlite-coco-person"
        if plant_weights:
            path = Path(plant_weights)
            checkpoint = torch.load(path, map_location="cpu", weights_only=True)
            if tuple(checkpoint["classes"]) != PLANT_CLASSES:
                raise ValueError("Plant checkpoint labels do not match the gateway label set")
            self.plant = ssdlite320_mobilenet_v3_large(
                weights=None, weights_backbone=None, num_classes=len(PLANT_CLASSES)
            ).eval()
            self.plant.load_state_dict(checkpoint["state_dict"])
            plant_version = "rhizo-ssdlite-" + sha256(path.read_bytes()).hexdigest()[:12]
            self.version = plant_version + ("+coco-person" if self.people else "")

    def run(self, image):
        width, height = image.size
        tensor = self.tensor(image.convert("RGB")).float() / 255

        def predict(model, names, categories):
            if model is None:
                return []
            with self.torch.inference_mode():
                result = model([tensor])[0]
            boxes = []
            for label_id, score, bounds in zip(result["labels"], result["scores"], result["boxes"]):
                score = float(score)
                if score < self.threshold:
                    continue
                label = names[int(label_id)]
                if label not in categories:
                    continue
                x1, y1, x2, y2 = bounds.tolist()
                if label == "person":
                    center = ((x1 + x2) / (2 * width), (y1 + y2) / (2 * height))
                    left, top, right, bottom = self.zone
                    if not (left <= center[0] <= right and top <= center[1] <= bottom):
                        continue
                bbox = [round(x1 * 640 / width), round(y1 * 480 / height),
                        round(x2 * 640 / width), round(y2 * 480 / height)]
                boxes.append({"label": label, "category": categories[label], "confidence": round(score, 4), "bbox": bbox})
                if len(boxes) == 100:
                    break
            return boxes

        plants = predict(self.plant, PLANT_CLASSES, CATEGORIES)
        people = predict(self.people, self.people_labels, {"person": "HUMAN_PRESENCE"}) if self.people else []
        damaged = [box for box in plants if CONDITIONS[box["label"]] == "PHYSICAL_DAMAGE"]
        stress = [box for box in plants if CONDITIONS[box["label"]] != "HEALTHY"]
        strongest = max(damaged or stress or plants, key=lambda box: box["confidence"], default=None)
        leaves = [box for box in plants if box["label"] in ("healthy_leaf", "discolored_leaf")]
        assessment = {"model_version": self.version}
        if leaves:
            assessment["leaf_count"] = len(leaves)
            assessment["discoloration_score"] = sum(box["label"] == "discolored_leaf" for box in leaves) / len(leaves)
        confidence = strongest["confidence"] if strongest else (people[0]["confidence"] if people else 0)
        detections = {
            "detections": plants + people, "mangrove_status": CONDITIONS[strongest["label"]] if strongest else "UNASSESSED",
            "physical_damage_detected": bool(damaged), "human_detected": bool(people), "confidence": confidence,
        }
        return assessment, detections
