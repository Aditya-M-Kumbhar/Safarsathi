import base64
import io
import json
import sys
import warnings
from collections import defaultdict

import face_recognition
import numpy as np
import pytesseract
from PIL import Image, ImageOps, ImageFilter, ImageStat

Image.MAX_IMAGE_PIXELS = 16000000
warnings.simplefilter("error", Image.DecompressionBombWarning)


def read(encoded):
    stream = io.BytesIO(base64.b64decode(encoded, validate=True))
    with Image.open(stream, formats=["JPEG", "PNG"]) as image:
        image.thumbnail((1800, 1800))
        return ImageOps.exif_transpose(image).convert("RGB")


def lines(image):
    gray = ImageOps.autocontrast(image.convert("L"))
    for mode, source in [(6, gray), (11, gray.filter(ImageFilter.SHARPEN))]:
        data = pytesseract.image_to_data(source, config=f"--psm {mode}",
                                         output_type=pytesseract.Output.DICT, timeout=10)
        groups = defaultdict(list)
        for i, word in enumerate(data["text"]):
            if word.strip():
                key = tuple(data[col][i] for col in ("block_num", "par_num", "line_num"))
                groups[key].append((word, max(0, float(data["conf"][i]))))
        for group in groups.values():
            yield {"text": " ".join(w for w, _ in group),
                   "confidence": min(c for _, c in group)}


def face(image):
    image.thumbnail((1200, 1200))
    pixels = np.array(image)
    boxes = face_recognition.face_locations(pixels)
    if len(boxes) != 1:
        return None, "multiple" if boxes else "missing"
    top, right, bottom, left = boxes[0]
    patch = image.crop((left, top, right, bottom)).convert("L")
    if min(patch.size) < 70 or ImageStat.Stat(patch).stddev[0] < 18:
        return None, "quality"
    edges = patch.resize((96, 96)).filter(ImageFilter.FIND_EDGES).crop((2, 2, 94, 94))
    if ImageStat.Stat(edges).mean[0] < 4:
        return None, "quality"
    return face_recognition.face_encodings(pixels, boxes, num_jitters=1)[0], None


inputs = json.load(sys.stdin)
licence, photo = map(read, inputs[:2])
observations = list(lines(licence))
a, first = face(licence)
b, second = face(photo)
distance = None if first or second else float(np.linalg.norm(a - b))
rc = list(lines(read(inputs[2]))) if len(inputs) == 3 else []
print(json.dumps({"registration": rc, "lines": observations, "distance": distance,
                  "issue": first or second or ("duplicate" if distance < 0.01 else None)}))
