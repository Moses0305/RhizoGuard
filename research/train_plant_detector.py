"""Train SSDLite on reviewed Rhizophora apiculata bounding-box annotations."""
import argparse
import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "hardware" / "gateway"))
from vision import PLANT_CLASSES

SPLITS = ("train", "validation", "test")


def load_manifest(path):
    rows = {split: [] for split in SPLITS}
    groups = {}
    images = set()
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        row = json.loads(line)
        split, group = row["split"], row["group"]
        location = (path.parent / row["image"]).resolve()
        if (split not in rows or not group or not row.get("reviewed_by") or
                not row.get("source") or not row.get("usage_rights") or
                row.get("species") != "Rhizophora apiculata" or
                not location.is_file() or location in images or groups.get(group, split) != split):
            raise ValueError(f"Row {number}: require a unique image, species, source, reviewer, rights and split-exclusive plot group")
        images.add(location)
        groups[group] = split
        for item in row["objects"]:
            x1, y1, x2, y2 = item["bbox"]
            if item["label"] not in PLANT_CLASSES[1:] or not (0 <= x1 < x2 <= 1 and 0 <= y1 < y2 <= 1):
                raise ValueError(f"Row {number}: invalid class or normalized box")
        rows[split].append({**row, "path": location})
    if any(not rows[split] for split in SPLITS):
        raise ValueError("Train, validation and independent test sets must all have reviewed images")
    train_labels = {obj["label"] for row in rows["train"] for obj in row["objects"]}
    if missing := set(PLANT_CLASSES[1:]) - train_labels:
        raise ValueError("Training set needs labelled examples of: " + ", ".join(sorted(missing)))
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--epochs", type=int, default=30)
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--device", default="cpu")
    args = parser.parse_args()
    if args.epochs < 1 or args.batch_size < 1:
        parser.error("Epochs and batch size must be positive")
    if args.output.exists():
        parser.error("Choose a new output path so an existing checkpoint is preserved")
    rows = load_manifest(args.manifest)

    import torch
    from PIL import Image
    from torchvision.models.detection import ssdlite320_mobilenet_v3_large, SSDLite320_MobileNet_V3_Large_Weights
    from torchvision.transforms.functional import pil_to_tensor

    random.seed(args.seed)
    torch.manual_seed(args.seed)
    device = torch.device(args.device)

    class ReviewedPhotos(torch.utils.data.Dataset):
        def __init__(self, items, training):
            self.items = items
            self.training = training

        def __len__(self):
            return len(self.items)

        def __getitem__(self, index):
            row = self.items[index]
            with Image.open(row["path"]) as original:
                image = original.convert("RGB")
            width, height = image.size
            if self.training and random.random() < 0.5:
                image = image.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
                boxes = [(1 - obj["bbox"][2], obj["bbox"][1], 1 - obj["bbox"][0], obj["bbox"][3]) for obj in row["objects"]]
            else:
                boxes = [obj["bbox"] for obj in row["objects"]]
            target = {
                "boxes": torch.tensor([[x1 * width, y1 * height, x2 * width, y2 * height] for x1, y1, x2, y2 in boxes],
                                      dtype=torch.float32).reshape(-1, 4),
                "labels": torch.tensor([PLANT_CLASSES.index(obj["label"]) for obj in row["objects"]], dtype=torch.int64),
            }
            return pil_to_tensor(image).float() / 255, target

    def build_loader(split):
        return torch.utils.data.DataLoader(ReviewedPhotos(rows[split], split == "train"), batch_size=args.batch_size,
                                           shuffle=split == "train", collate_fn=lambda batch: tuple(zip(*batch)))

    model = ssdlite320_mobilenet_v3_large(weights=None, weights_backbone=None, num_classes=len(PLANT_CLASSES))
    pretrained = SSDLite320_MobileNet_V3_Large_Weights.DEFAULT.get_state_dict(progress=True, check_hash=True)
    current = model.state_dict()
    shared = {name: tensor for name, tensor in pretrained.items()
              if name in current and tensor.shape == current[name].shape}
    model.load_state_dict(shared, strict=False)
    model.to(device)
    optimizer = torch.optim.AdamW((p for p in model.parameters() if p.requires_grad), lr=0.0003)
    train, validation = build_loader("train"), build_loader("validation")

    def batch_loss(batch):
        images, targets = batch
        images = [image.to(device) for image in images]
        targets = [{key: value.to(device) for key, value in target.items()} for target in targets]
        loss = sum(model(images, targets).values())
        if not torch.isfinite(loss):
            raise ValueError("Training produced non-finite loss")
        return loss

    best = float("inf")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    model.train()
    for layer in model.modules():
        if isinstance(layer, torch.nn.BatchNorm2d):
            layer.eval()
    for epoch in range(1, args.epochs + 1):
        train_loss = 0.0
        for batch in train:
            optimizer.zero_grad()
            loss = batch_loss(batch)
            loss.backward()
            optimizer.step()
            train_loss += loss.item()
        with torch.no_grad():
            validation_loss = sum(batch_loss(batch).item() for batch in validation) / len(validation)
        print(json.dumps({"epoch": epoch, "train_loss": train_loss / len(train), "validation_loss": validation_loss}), flush=True)
        if validation_loss < best:
            best = validation_loss
            temporary = args.output.with_suffix(args.output.suffix + ".tmp")
            torch.save({"classes": list(PLANT_CLASSES), "state_dict": model.state_dict()}, temporary)
            temporary.replace(args.output)


if __name__ == "__main__":
    main()
