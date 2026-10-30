"""label.html: the experiment images in a shuffled order, case hidden, for blind labelling.

Writes label.html (images embedded) and key.json (image id -> file and case), which the page never
sees. Usage: python gen_label.py DIR
"""
import base64
import io
import json
import random
import sys
from pathlib import Path

from PIL import Image

HERE = Path(sys.argv[1])
ROUND = sys.argv[2] if len(sys.argv) > 2 else ""          # "" = round 1 (out/), "3" = out3/
OUTDIR = HERE / f"out{ROUND}"
results = json.loads((OUTDIR / "results.json").read_text())
files = [(case, img["file"]) for case, entry in results["cases"].items() for img in entry["images"] if img.get("file")]
random.Random(20261030 + int(ROUND or 0)).shuffle(files)
key = {f"img_{i + 1:02d}": {"file": f, "case": c} for i, (c, f) in enumerate(files)}
(HERE / f"key{ROUND}.json").write_text(json.dumps(key, indent=1))

QUESTIONS = [
    ("face", "Góc mặt của Conan", [("front", "Chính diện"), ("three_quarter", "3/4"), ("profile", "Nghiêng hẳn (profile)"),
                                   ("back", "Thấy lưng / gáy"), ("unclear", "Không rõ")]),
    ("nose", "Mũi (mặt) của Conan hướng về phía nào trên màn hình", [("screen_left", "Trái màn hình"), ("screen_right", "Phải màn hình"),
                                                                    ("camera", "Thẳng vào camera"), ("unclear", "Không rõ")]),
    ("gaze", "Mắt của Conan nhìn về đâu", [("screen_left", "Trái màn hình"), ("screen_right", "Phải màn hình"),
                                         ("camera", "Vào camera"), ("unclear", "Không rõ")]),
]
cards = []
for image_id, item in key.items():
    img = Image.open(OUTDIR / item["file"]).convert("RGB")
    img.thumbnail((1200, 1200))
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=88)
    src = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    rows = []
    for name, label, options in QUESTIONS:
        opts = "".join(f'<label><input type="radio" name="{image_id}|{name}" value="{v}"> {t}</label>' for v, t in options)
        rows.append(f'<div class="q"><b>{label}</b><div class="opts">{opts}</div></div>')
    rows.append(f'<div class="q"><b>Ghi chú</b> <input class="note" name="{image_id}|note" type="text"></div>')
    cards.append(f'<section class="card"><h2>{image_id}</h2><img src="{src}" alt="">{"".join(rows)}</section>')

page = f"""<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chấm hướng mặt</title><style>
:root{{--bg:#fafafa;--fg:#1a1a1a;--card:#fff;--line:#ddd;--accent:#0b62d6}}
@media (prefers-color-scheme: dark){{:root{{--bg:#16181c;--fg:#eee;--card:#1f2228;--line:#333;--accent:#6aa8ff}}}}
body{{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}}
header{{position:sticky;top:0;background:var(--card);border-bottom:1px solid var(--line);padding:10px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;z-index:2}}
main{{max-width:1100px;margin:0 auto;padding:16px}} .card{{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin-bottom:20px}}
img{{width:100%;height:auto;border-radius:8px}} .q{{border-top:1px solid var(--line);padding:10px 0}} .opts{{display:flex;flex-wrap:wrap;gap:14px;margin-top:6px}}
.note{{width:60%;min-width:200px}} button{{background:var(--accent);color:#fff;border:0;border-radius:8px;padding:8px 14px;font-size:14px;cursor:pointer}}
</style></head><body>
<header><b>Chấm hướng mặt{" (vòng " + ROUND + ")" if ROUND else ""}: {len(key)} ảnh, thứ tự ngẫu nhiên, không cho biết ảnh được yêu cầu hướng nào</b>
<span>Trái/phải là trái/phải <b>màn hình</b> (của người xem).</span>
<button id="dl" type="button">Tải view_labels{ROUND and "_round" + ROUND}.json</button></header>
<main>{''.join(cards)}</main>
<script>
document.getElementById("dl").addEventListener("click", () => {{
  const out = {{}};
  for (const el of document.querySelectorAll("input")) {{
    const [img, q] = el.name.split("|");
    out[img] = out[img] || {{}};
    if (el.type === "text") {{ if (el.value) out[img][q] = el.value; }}
    else if (el.checked) out[img][q] = el.value;
  }}
  const blob = new Blob([JSON.stringify({{labeller: "operator (human)", labels: out}}, null, 1)], {{type: "application/json"}});
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "view_labels{ROUND and "_round" + ROUND}.json"; a.click();
}});
</script></body></html>"""
(HERE / f"label{ROUND}.html").write_text(page, encoding="utf-8")
print(len(key), "images")
