"""confirm.html: the operator confirms the AI pre-labels (case still hidden).

Images where the two AI label sets disagree come first, unselected, with both opinions; the agreed
ones are pre-filled. The excluded duplicate is left out. Usage: python gen_confirm.py DIR
"""
import base64
import io
import json
import random
import sys
from pathlib import Path

from PIL import Image

HERE = Path(sys.argv[1])
results = json.loads((HERE / "out" / "results.json").read_text())
key = json.loads((HERE / "key.json").read_text())
key = {i: v for i, v in key.items() if v["file"] != "front_turn_right_1.png"}
A = json.loads((HERE / "labels_ai_a.json").read_text())["labels"]
B = json.loads((HERE / "labels_ai_b.json").read_text())["labels"]
disputed = [i for i in key if any(A[i][q] != B[i][q] for q in ("face", "nose", "gaze"))]
key = {i: key[i] for i in [*disputed, *[i for i in key if i not in disputed]]}
del random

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
    img = Image.open(HERE / "out" / item["file"]).convert("RGB")
    img.thumbnail((1200, 1200))
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=88)
    src = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    rows = []
    for name, label, options in QUESTIONS:
        agreed = A[image_id][name] if A[image_id][name] == B[image_id][name] else None
        names = dict(options)
        opts = "".join(
            f'<label><input type="radio" name="{image_id}|{name}" value="{v}"{" checked" if v == agreed else ""}> {t}</label>'
            for v, t in options)
        hint = ("" if agreed else f'<div class="hint">AI A: {names[A[image_id][name]]} · AI B: {names[B[image_id][name]]}</div>')
        rows.append(f'<div class="q"><b>{label}</b>{hint}<div class="opts">{opts}</div></div>')
    rows.append(f'<div class="q"><b>Ghi chú</b> <input class="note" name="{image_id}|note" type="text"></div>')
    tag = "Hai AI chấm khác nhau: chấm lại" if image_id in disputed else "Hai AI chấm giống nhau: xác nhận hoặc sửa"
    cards.append(f'<section class="card"><h2>{image_id} <small>{tag}</small></h2><img src="{src}" alt="">{"".join(rows)}</section>')

page = f"""<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chấm hướng mặt</title><style>
:root{{--bg:#fafafa;--fg:#1a1a1a;--card:#fff;--line:#ddd;--accent:#0b62d6}}
@media (prefers-color-scheme: dark){{:root{{--bg:#16181c;--fg:#eee;--card:#1f2228;--line:#333;--accent:#6aa8ff}}}}
body{{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}}
header{{position:sticky;top:0;background:var(--card);border-bottom:1px solid var(--line);padding:10px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;z-index:2}}
main{{max-width:1100px;margin:0 auto;padding:16px}} .card{{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin-bottom:20px}}
img{{width:100%;height:auto;border-radius:8px}} .q{{border-top:1px solid var(--line);padding:10px 0}} .opts{{display:flex;flex-wrap:wrap;gap:14px;margin-top:6px}}
.note{{width:60%;min-width:200px}} .hint{{color:#c25e00;font-size:13px}} small{{font-weight:normal;font-size:13px;opacity:.75}} button{{background:var(--accent);color:#fff;border:0;border-radius:8px;padding:8px 14px;font-size:14px;cursor:pointer}}
</style></head><body>
<header><b>Xác nhận nhãn hướng mặt: {len(key)} ảnh ({len(disputed)} ảnh hai AI chấm khác nhau ở đầu), không cho biết ảnh được yêu cầu hướng nào</b>
<span>Trái/phải là trái/phải <b>màn hình</b> (của người xem).</span>
<button id="dl" type="button">Tải view_labels_confirmed.json</button></header>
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
  const blob = new Blob([JSON.stringify({{labeller: "operator (human), confirming AI pre-labels", labels: out}}, null, 1)], {{type: "application/json"}});
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "view_labels_confirmed.json"; a.click();
}});
</script></body></html>"""
(HERE / "confirm.html").write_text(page, encoding="utf-8")
print(len(key), "images")
