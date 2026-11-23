import argparse
import json
import os
import sys
import tempfile
from pathlib import Path


_ENGINES = {}


def configure_package_environment(package_dir: Path) -> None:
    model_root = package_dir / "models"
    for name, value in {
        "HF_HOME": model_root / "huggingface",
        "PADDLE_HOME": model_root / "paddle",
        "PADDLEOCR_HOME": model_root / "paddleocr",
        "PADDLEX_HOME": model_root / "paddlex",
        "XDG_CACHE_HOME": model_root / "cache",
        "HOME": package_dir,
        "USERPROFILE": package_dir,
        "APPDATA": package_dir / "appdata",
        "LOCALAPPDATA": package_dir / "localappdata",
    }.items():
        os.environ[name] = str(value)
    os.environ.setdefault("PADDLE_PDX_MODEL_SOURCE", "BOS")
    os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
    os.environ.setdefault("FLAGS_allocator_strategy", "auto_growth")
    model_root.mkdir(parents=True, exist_ok=True)


def to_float(value, default=None):
    try:
        return float(value)
    except Exception:
        return default


def box_to_list(box):
    if box is None:
        return None
    try:
        return [[float(point[0]), float(point[1])] for point in box]
    except Exception:
        return None


def boolean_profile_value(profile: dict, key: str, default: bool = False) -> bool:
    value = profile.get(key)
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"1", "true", "yes", "on"}


def otsu_threshold(histogram):
    total = sum(histogram)
    if total <= 0:
        return 160
    sum_total = sum(index * count for index, count in enumerate(histogram))
    sum_background = 0.0
    weight_background = 0
    best_variance = -1.0
    best_threshold = 160
    for threshold, count in enumerate(histogram):
        weight_background += count
        if weight_background == 0:
            continue
        weight_foreground = total - weight_background
        if weight_foreground == 0:
            break
        sum_background += threshold * count
        mean_background = sum_background / weight_background
        mean_foreground = (sum_total - sum_background) / weight_foreground
        variance = weight_background * weight_foreground * (mean_background - mean_foreground) ** 2
        if variance > best_variance:
            best_variance = variance
            best_threshold = threshold
    return max(96, min(210, best_threshold))


def preprocess_for_ocr(image_path: Path, profile: dict) -> Path:
    mode = str(profile.get("preprocessMode") or "balanced").strip().lower()
    if mode in {"", "none", "off", "raw"}:
        return image_path

    from PIL import Image, ImageFilter, ImageOps

    image = Image.open(image_path)
    image = ImageOps.exif_transpose(image).convert("L")
    contrast_cutoff = max(0.0, min(8.0, to_float(profile.get("preprocessContrastCutoff"), 1.0) or 0.0))
    image = ImageOps.autocontrast(image, cutoff=contrast_cutoff)

    should_denoise = boolean_profile_value(profile, "preprocessDenoise", mode in {"ancient-degraded", "degraded", "binary-lineart"})
    if should_denoise:
        image = image.filter(ImageFilter.MedianFilter(size=3))

    should_boost_ink = boolean_profile_value(profile, "preprocessInkBoost", False)
    if should_boost_ink:
        image = image.filter(ImageFilter.MinFilter(size=3))

    should_sharpen = boolean_profile_value(profile, "preprocessSharpen", mode in {"balanced", "ancient-degraded", "degraded", "binary-lineart"})
    if should_sharpen:
        radius = max(0.2, min(2.5, to_float(profile.get("preprocessSharpenRadius"), 1.0) or 1.0))
        percent = int(max(80, min(260, to_float(profile.get("preprocessSharpenPercent"), 145) or 145)))
        threshold = int(max(0, min(12, to_float(profile.get("preprocessSharpenThreshold"), 3) or 3)))
        image = image.filter(ImageFilter.UnsharpMask(radius=radius, percent=percent, threshold=threshold))

    should_threshold = boolean_profile_value(profile, "preprocessThreshold", mode in {"binary-lineart"})
    if should_threshold:
        threshold = int(max(72, min(230, to_float(profile.get("preprocessThresholdValue"), None) or otsu_threshold(image.histogram()))))
        image = image.point(lambda value: 255 if value > threshold else 0, mode="1").convert("L")

    if boolean_profile_value(profile, "preprocessInvert", False):
        image = ImageOps.invert(image)

    output_path = image_path.with_name(f"{image_path.stem}-preprocessed.png")
    image.convert("RGB").save(output_path)
    return output_path


def sorted_blocks(blocks, direction="horizontal-ltr"):
    legacy = {
        "vertical-rl": "vertical-ttb-rtl",
        "vertical-rtl": "vertical-ttb-rtl",
        "vertical-lr": "vertical-ttb-ltr",
        "vertical-ltr": "vertical-btt-rtl",
        "horizontal-ltr": "horizontal-ltr-ttb",
        "horizontal-rtl": "horizontal-rtl-ttb",
    }
    direction = legacy.get(direction, direction or "horizontal-ltr-ttb")

    def center(block):
        box = block.get("box") or []
        xs = [point[0] for point in box if isinstance(point, list) and len(point) >= 2]
        ys = [point[1] for point in box if isinstance(point, list) and len(point) >= 2]
        if not xs or not ys:
            return 0.0, 0.0
        return sum(xs) / len(xs), sum(ys) / len(ys)

    if direction == "vertical-ttb-rtl":
        return sorted(blocks, key=lambda item: (-center(item)[0], center(item)[1]))
    if direction == "vertical-ttb-ltr":
        return sorted(blocks, key=lambda item: (center(item)[0], center(item)[1]))
    if direction == "vertical-btt-rtl":
        return sorted(blocks, key=lambda item: (-center(item)[0], -center(item)[1]))
    if direction == "vertical-btt-ltr":
        return sorted(blocks, key=lambda item: (center(item)[0], -center(item)[1]))
    if direction == "horizontal-rtl-ttb":
        return sorted(blocks, key=lambda item: (center(item)[1], -center(item)[0]))
    if direction == "horizontal-ltr-btt":
        return sorted(blocks, key=lambda item: (-center(item)[1], center(item)[0]))
    if direction == "horizontal-rtl-btt":
        return sorted(blocks, key=lambda item: (-center(item)[1], -center(item)[0]))
    return sorted(blocks, key=lambda item: (center(item)[1], center(item)[0]))


def blocks_to_text(blocks):
    return "\n".join(block["text"] for block in blocks if block.get("text"))


def make_test_image(path: Path) -> None:
    from PIL import Image, ImageDraw, ImageFont

    image = Image.new("RGB", (960, 260), "white")
    draw = ImageDraw.Draw(image)
    font_candidates = [
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\simsun.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
    ]
    font = None
    for candidate in font_candidates:
        if Path(candidate).exists():
            font = ImageFont.truetype(candidate, 56)
            break
    if font is None:
        font = ImageFont.load_default()
    draw.text((48, 48), "天地玄黄 宇宙洪荒", fill="black", font=font)
    draw.text((48, 142), "OCR TEST ABC", fill="black", font=font)
    image.save(path)


def render_pdf_page(pdf_path: Path, page_number: int, out_dir: Path, dpi: int) -> Path:
    import fitz

    doc = fitz.open(str(pdf_path))
    try:
        page = doc.load_page(page_number - 1)
        matrix = fitz.Matrix(dpi / 72.0, dpi / 72.0)
        pixmap = page.get_pixmap(matrix=matrix, alpha=False)
        image_path = out_dir / f"page-{page_number:06d}.png"
        pixmap.save(str(image_path))
        return image_path
    finally:
        doc.close()


def normalize_rapidocr_output(result):
    boxes = getattr(result, "boxes", None)
    txts = getattr(result, "txts", None)
    scores = getattr(result, "scores", None)
    if txts is None and isinstance(result, tuple) and result:
        rows = result[0] or []
        blocks = []
        for row in rows:
            if not row or len(row) < 2:
                continue
            text = row[1][0] if isinstance(row[1], (list, tuple)) else row[1]
            score = row[1][1] if isinstance(row[1], (list, tuple)) and len(row[1]) > 1 else None
            blocks.append({"text": str(text or ""), "score": to_float(score), "box": box_to_list(row[0])})
        return blocks
    blocks = []
    texts = list(txts) if txts is not None else []
    score_list = list(scores) if scores is not None else [None] * len(texts)
    box_list = list(boxes) if boxes is not None else [None] * len(texts)
    for index, text in enumerate(texts):
        score = score_list[index] if index < len(score_list) else None
        box = box_list[index] if index < len(box_list) else None
        blocks.append({"text": str(text or ""), "score": to_float(score), "box": box_to_list(box)})
    return blocks


def ocr_with_rapidocr(image_path: Path, profile: dict, package_dir: Path):
    key = ("rapidocr",)
    if key not in _ENGINES:
        from rapidocr import RapidOCR

        _ENGINES[key] = RapidOCR()
    result = _ENGINES[key](str(image_path), use_det=True, use_cls=True, use_rec=True)
    return normalize_rapidocr_output(result)


def ocr_with_cnocr(image_path: Path, profile: dict, package_dir: Path):
    rec_model = profile.get("recModelName") or "chinese_cht_PP-OCRv3"
    det_model = profile.get("detModelName") or "db_shufflenet_v2"
    rec_root = Path(profile.get("recModelDir") or profile.get("trainedRecModelDir") or package_dir / "models" / "cnocr")
    det_root = Path(profile.get("detModelDir") or profile.get("trainedDetModelDir") or package_dir / "models" / "cnstd")
    key = ("cnocr", rec_model, det_model, str(rec_root), str(det_root))
    if key not in _ENGINES:
        from cnocr import CnOcr

        _ENGINES[key] = CnOcr(
            rec_model_name=rec_model,
            det_model_name=det_model,
            rec_model_backend="onnx",
            det_model_backend="onnx",
            rec_root=str(rec_root),
            det_root=str(det_root),
        )
    rows = _ENGINES[key].ocr(str(image_path))
    blocks = []
    for row in rows or []:
        if isinstance(row, dict):
            text = row.get("text")
            if text is None:
                text = row.get("ocr_text")
            score = row.get("score")
            if score is None:
                score = row.get("prob")
            box = row.get("position")
            if box is None:
                box = row.get("box")
        elif isinstance(row, (list, tuple)) and len(row) >= 2:
            text = row[1]
            score = row[2] if len(row) > 2 else None
            box = row[0]
        else:
            continue
        blocks.append({"text": str(text or ""), "score": to_float(score), "box": box_to_list(box)})
    return blocks


def extract_blocks_from_paddle_item(item):
    if hasattr(item, "json"):
        try:
            item = item.json
        except Exception:
            pass
    if hasattr(item, "res"):
        try:
            item = item.res
        except Exception:
            pass
    if isinstance(item, dict) and isinstance(item.get("res"), dict):
        item = item["res"]
    if not isinstance(item, dict):
        return []

    if isinstance(item.get("parsing_res_list"), list):
        blocks = []
        for index, block in enumerate(item["parsing_res_list"]):
            text = block.get("block_content") or block.get("text") or ""
            if not text:
                continue
            points = block.get("block_polygon_points")
            if points is None and isinstance(block.get("block_bbox"), list) and len(block["block_bbox"]) >= 4:
                x1, y1, x2, y2 = block["block_bbox"][:4]
                points = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]
            blocks.append({
                "text": str(text),
                "score": to_float(block.get("score")),
                "box": box_to_list(points),
                "index": index,
            })
        if blocks:
            return blocks

    if isinstance(item.get("markdown"), dict):
        markdown_text = item["markdown"].get("markdown_texts") or item["markdown"].get("markdown_text") or ""
        if markdown_text:
            return [{"text": str(markdown_text), "score": None, "box": None}]

    candidates = []
    for key in ("rec_texts", "texts", "text", "markdown_text", "md_content"):
        value = item.get(key)
        if isinstance(value, list):
            candidates.extend(str(part) for part in value if part)
        elif isinstance(value, str) and value.strip():
            candidates.append(value)

    boxes = item.get("rec_boxes")
    if boxes is None:
        boxes = item.get("rec_polys")
    if boxes is None:
        boxes = item.get("dt_polys")
    if boxes is None:
        boxes = item.get("boxes")
    scores = item.get("rec_scores")
    if scores is None:
        scores = item.get("scores")
    box_list = list(boxes) if boxes is not None else []
    score_list = list(scores) if scores is not None else []
    blocks = []
    for index, text in enumerate(candidates):
        box = box_list[index] if index < len(box_list) else None
        score = score_list[index] if index < len(score_list) else None
        blocks.append({"text": text, "score": to_float(score), "box": box_to_list(box)})
    if not blocks and candidates:
        blocks.append({"text": "\n".join(candidates), "score": None, "box": None})
    return blocks


def ocr_with_paddleocr(image_path: Path, profile: dict, package_dir: Path):
    mode = profile.get("runnerMode") or "paddleocr"
    rec_model_dir = profile.get("textRecognitionModelDir") or profile.get("recModelDir") or profile.get("trainedRecModelDir")
    det_model_dir = profile.get("textDetectionModelDir") or profile.get("detModelDir") or profile.get("trainedDetModelDir")
    key = ("paddle", mode, str(rec_model_dir or ""), str(det_model_dir or ""))
    if key not in _ENGINES:
        from paddleocr import PaddleOCR

        kwargs = {
            "use_doc_orientation_classify": bool(profile.get("useDocOrientation", False)),
            "use_doc_unwarping": bool(profile.get("useDocUnwarping", False)),
            "use_textline_orientation": bool(profile.get("useTextlineOrientation", True)),
        }
        if profile.get("detModelName"):
            kwargs["text_detection_model_name"] = profile["detModelName"]
        if profile.get("recModelName"):
            kwargs["text_recognition_model_name"] = profile["recModelName"]
        if det_model_dir:
            kwargs["text_detection_model_dir"] = str(det_model_dir)
        if rec_model_dir:
            kwargs["text_recognition_model_dir"] = str(rec_model_dir)
        _ENGINES[key] = PaddleOCR(**kwargs)
    engine = _ENGINES[key]
    try:
        result = engine.predict(str(image_path))
    except Exception:
        result = engine.ocr(str(image_path), cls=True)
    blocks = []
    for item in result or []:
        blocks.extend(extract_blocks_from_paddle_item(item))
    return blocks


def ocr_with_paddle_structure(image_path: Path, profile: dict, package_dir: Path):
    key = ("paddle-structure",)
    if key not in _ENGINES:
        from paddleocr import PPStructureV3

        _ENGINES[key] = PPStructureV3()
    output = _ENGINES[key].predict(str(image_path))
    blocks = []
    for item in output or []:
        blocks.extend(extract_blocks_from_paddle_item(item))
    return blocks


def ocr_with_paddle_vl(image_path: Path, profile: dict, package_dir: Path):
    key = ("paddle-vl",)
    if key not in _ENGINES:
        from paddleocr import PaddleOCRVL

        _ENGINES[key] = PaddleOCRVL(
            use_doc_orientation_classify=bool(profile.get("useDocOrientation", False)),
            use_doc_unwarping=bool(profile.get("useDocUnwarping", False)),
        )
    output = _ENGINES[key].predict(str(image_path))
    blocks = []
    for item in output or []:
        blocks.extend(extract_blocks_from_paddle_item(item))
    return blocks


def ocr_image(engine: str, image_path: Path, profile: dict, package_dir: Path):
    if engine == "rapidocr":
        return ocr_with_rapidocr(image_path, profile, package_dir)
    if engine == "cnocr":
        return ocr_with_cnocr(image_path, profile, package_dir)
    if engine == "paddleocr":
        return ocr_with_paddleocr(image_path, profile, package_dir)
    if engine == "paddle-structure":
        return ocr_with_paddle_structure(image_path, profile, package_dir)
    if engine == "paddle-vl":
        return ocr_with_paddle_vl(image_path, profile, package_dir)
    raise RuntimeError(f"Unknown OCR engine: {engine}")


def run_pages(args, profile):
    package_dir = Path(args.package_dir).resolve()
    configure_package_environment(package_dir)
    pages = [int(part) for part in args.pages.split(",") if part.strip()]
    results = []
    with tempfile.TemporaryDirectory(prefix="scrutario-ocr-") as temp:
        temp_dir = Path(temp)
        for page_number in pages:
            image_path = render_pdf_page(Path(args.pdf), page_number, temp_dir, int(args.dpi))
            image_path = preprocess_for_ocr(image_path, profile)
            from PIL import Image
            with Image.open(image_path) as rendered:
                page_width, page_height = rendered.size
            blocks = ocr_image(args.engine, image_path, profile, package_dir)
            for block in blocks:
                block["pageWidth"] = page_width
                block["pageHeight"] = page_height
            blocks = sorted_blocks(blocks, profile.get("writingDirection") or args.direction)
            results.append({
                "page": page_number,
                "text": blocks_to_text(blocks),
                "blocks": blocks,
            })
    print(json.dumps({"ok": True, "pages": results}, ensure_ascii=False))


def run_self_test(args, profile):
    package_dir = Path(args.package_dir).resolve()
    configure_package_environment(package_dir)
    with tempfile.TemporaryDirectory(prefix="scrutario-ocr-selftest-") as temp:
        image_path = Path(temp) / "self-test.png"
        make_test_image(image_path)
        image_path = preprocess_for_ocr(image_path, profile)
        blocks = ocr_image(args.engine, image_path, profile, package_dir)
        blocks = sorted_blocks(blocks, profile.get("writingDirection") or args.direction)
        text = blocks_to_text(blocks)
        if not text.strip():
            raise RuntimeError("自检图片没有识别到文本")
        print(json.dumps({
            "ok": True,
            "chars": len("".join(text.split())),
            "blocks": len(blocks),
            "sample": text.replace("\n", "")[:80],
        }, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", required=True)
    parser.add_argument("--package-dir", required=True)
    parser.add_argument("--profile-json", default="{}")
    parser.add_argument("--direction", default="horizontal-ltr")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--pdf")
    parser.add_argument("--pages", default="")
    parser.add_argument("--dpi", default="220")
    args = parser.parse_args()
    profile = json.loads(args.profile_json or "{}")
    if args.self_test:
        run_self_test(args, profile)
    else:
        if not args.pdf or not args.pages:
            raise RuntimeError("--pdf and --pages are required")
        run_pages(args, profile)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        raise
