import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.parse
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("reading_export", ROOT / "addon/content/reading-workspace/export_note.py")
EXPORT = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(EXPORT)


def resolve_pandoc():
    lock_file = ROOT / ".runtime/runtime-lock.json"
    if lock_file.exists():
        candidate = Path(json.loads(lock_file.read_text())["pandoc"]["binary"])
        if candidate.exists():
            return str(candidate)
    local_bin = next((ROOT / ".runtime/pandoc").rglob("bin/pandoc"), None)
    if local_bin and local_bin.exists():
        return str(local_bin)
    found = shutil.which("pandoc")
    if found:
        return found
    raise FileNotFoundError("Could not locate pandoc binary in .runtime/pandoc or PATH")


PANDOC = resolve_pandoc()
NS = {"w": EXPORT.W, "m": "http://schemas.openxmlformats.org/officeDocument/2006/math"}


def fixture():
    uri = "http://zotero.org/users/local/TESTUSER/items/TESTPAPR"
    items = [{"uris": [uri], "itemData": {"id": uri, "type": "article-journal", "title": "Controller study test fixture", "author": [{"family": "Workspace", "given": "Test"}], "issued": {"date-parts": [[2026]]}}}]
    citation = {"citationItems": [{"uris": [uri], "locator": "2", "label": "page"}], "properties": {}}
    encode = lambda value: urllib.parse.quote(json.dumps(value, ensure_ascii=False))
    source = f'''<div data-schema-version="10" data-citation-items="{encode(items)}">
    <h1>2026_Workspace_控制误差研究</h1>
    <h2>论文题目</h2><p>Controller study test fixture</p>
    <h2>作者与年份</h2><p>Test Workspace，2026。</p>
    <h2>期刊或会议</h2><p>排版验收样例，不对应真实发表。</p>
    <h2>动态引文</h2><p>给定载荷条件下，控制器以跟踪误差为目标 <span class="citation" data-citation="{encode(citation)}">[1, p. 2]</span>。</p>
    <h2>摘要</h2>
    <p>本测试笔记用于核验中文正文、公式、表格以及文献引文的导出。控制器在给定载荷条件下减小跟踪误差，适用范围需要根据原文证据确认。</p>
    <h2>研究问题</h2><p>本样例用于检验既有十一栏结构、中文排版和跨页行为，不作真实论文结论。</p>
    <h2>核心方法</h2><p>力与加速度的关系为 <span class="math">$F=ma$</span>。</p>
    <pre class="math">$$x_{{t+1}}=Ax_t+Bu_t$$</pre>
    <h2>实验与结论</h2><p>引文保留实查页码。以下表格为测试结构。</p>
    <table><tr><th>条件</th><th>说明</th></tr><tr><td>控制周期</td><td>测试数据用于验证排版</td></tr><tr><td>证据位置</td><td>PDF 第 2 页</td></tr></table>
    <h2>发表价值</h2><p>这里只验收版式，不推断发表价值。</p>
    <h2>关键图或公式</h2><p>公式应保持可编辑的 Word 数学对象。</p>
    <h2>个人记录</h2><p>这里是用户个人文字，导出后应完整保留。</p></div>'''
    return {"html": source, "layout": "reading-table", "assets": [], "citationLabels": ["[1, p. 2]"], "bibliographyText": "[1] T. Workspace, ‘Controller study test fixture’, 2026."}


class WordExportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="rw-word-", dir=ROOT / ".test-results")
        self.path = Path(self.temp.name) / "notes.docx"

    def tearDown(self):
        self.temp.cleanup()

    def test_native_content_math_and_citation_fields(self):
        result = EXPORT.export_note(fixture(), self.path, PANDOC)
        self.assertEqual(result["citations"], 1)
        self.assertEqual(result["dynamicCitationRefresh"], "requires-word-zotero-verification")
        with zipfile.ZipFile(self.path) as archive:
            source = archive.read("word/document.xml").decode()
            document = ET.fromstring(source)
            self.assertNotIn("altChunk", source)
            self.assertGreaterEqual(len(document.findall(".//m:oMath", NS)), 2)
            fields = [n.text or "" for n in document.findall(".//w:instrText", NS)]
            self.assertEqual(len(fields), 2)
            self.assertIn("ZOTERO_ITEM CSL_CITATION", fields[0])
            data = json.loads(fields[0].split("CSL_CITATION", 1)[1])
            self.assertEqual(data["citationItems"][0]["locator"], "2")
            self.assertEqual(data["citationItems"][0]["itemData"]["title"], "Controller study test fixture")
            self.assertIn("ZOTERO_BIBL", fields[1])
            self.assertIn("ZOTERO_PREF_1", archive.read("docProps/custom.xml").decode())
            self.assertIn("用户个人文字", source)
            self.assertGreaterEqual(len(document.findall(".//w:tbl", NS)), 2)
            main = document.find("w:body/w:tbl", NS)
            labels = ["".join(n.text or "" for n in row.find("w:tc", NS).iter(f"{{{EXPORT.W}}}t")) for row in main.findall("w:tr", NS)]
            self.assertEqual(labels, ["论文题目", "作者与年份", "期刊或会议", "动态引文", "摘要", "研究问题", "核心方法", "实验与结论", "发表价值", "关键图或公式", "个人记录"])
            self.assertEqual(document.find(".//w:pgSz", NS).get(f"{{{EXPORT.W}}}w"), "11906")
            self.assertEqual([n.get(f"{{{EXPORT.W}}}w") for n in main.findall("w:tblGrid/w:gridCol", NS)], ["1821", "7913"])
            self.assertIn("PAGE", archive.read("word/reading-workspace-footer.xml").decode())

    def test_reference_hash_change_is_refused(self):
        payload = fixture()
        payload["reference"] = {"path": str(self.path), "sha256": "0" * 64}
        self.path.write_bytes(b"changed reference")
        with self.assertRaisesRegex(ValueError, "reference changed"):
            EXPORT.export_note(payload, self.path.with_name("other.docx"), PANDOC)

    def test_csl_label_count_mismatch_is_refused(self):
        payload = fixture()
        payload["citationLabels"] = []
        with self.assertRaisesRegex(ValueError, "citation|Citation"):
            EXPORT.export_note(payload, self.path, PANDOC)

    def test_missing_csl_data_is_refused(self):
        payload = fixture()
        payload["html"] = payload["html"].replace("data-citation-items=", "data-discarded=")
        with self.assertRaisesRegex(ValueError, "CSL"):
            EXPORT.export_note(payload, self.path, PANDOC)

    def test_remote_images_are_not_fetched(self):
        payload = {"html": '<h1>Notes</h1><p><img src="http://127.0.0.1:1/private.png"></p>', "assets": []}
        EXPORT.export_note(payload, self.path, PANDOC)
        with zipfile.ZipFile(self.path) as archive:
            self.assertIn("图片请在原笔记查看", archive.read("word/document.xml").decode())

    def test_embedded_figures_fit_the_content_cell_and_keep_aspect_ratio(self):
        from PIL import Image
        image = Path(self.temp.name) / "wide-figure.png"
        Image.new("RGB", (4000, 1000), "white").save(image)
        payload = fixture()
        payload["assets"] = [str(image)]
        payload["html"] = payload["html"].replace("<h2>关键图或公式</h2>", f'<h2>关键图或公式</h2><p><img src="{image}" width="4000" height="1000" alt="图 1" /></p><p>图 1：宽图版式测试。</p>')
        EXPORT.export_note(payload, self.path, PANDOC)
        with zipfile.ZipFile(self.path) as archive:
            doc = ET.fromstring(archive.read("word/document.xml"))
            extent = doc.find(".//{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}extent")
            self.assertIsNotNone(extent)
            width, height = int(extent.get("cx")), int(extent.get("cy"))
            self.assertLessEqual(width, (7913 - 200) * 635)
            self.assertAlmostEqual(width / height, 4, places=4)
            self.assertTrue(any(n.startswith("word/media/") for n in archive.namelist()))

    def test_cli_preserves_existing_word(self):
        self.path.write_bytes(b"personal changes")
        input_path = Path(self.temp.name) / "input.json"
        input_path.write_text(json.dumps(fixture()))
        process = subprocess.run([sys.executable, str(ROOT / "addon/content/reading-workspace/export_note.py"), "--input", str(input_path), "--output", str(self.path), "--pandoc", PANDOC], capture_output=True, text=True, check=True)
        result = json.loads(process.stdout)
        self.assertEqual(self.path.read_bytes(), b"personal changes")
        self.assertTrue(Path(result["output"]).name.endswith(".v2.docx"))


if __name__ == "__main__":
    (ROOT / ".test-results").mkdir(exist_ok=True)
    if "--sample" in sys.argv:
        target = ROOT / ".test-results/word-layout-fixture.docx"
        payload = fixture()
        # Synthetic long paragraphs exercise pagination without borrowing paper content.
        body = "本段是用于排版验收的中文样例。正式精读应核对原文、边界条件与证据位置，不把缺失信息写成结论。"
        payload["html"] = payload["html"].replace("<h2>研究问题</h2>", "<p>" + body * 10 + "</p><h2>研究问题</h2>")
        payload["html"] = payload["html"].replace("<h2>实验与结论</h2>", "<p>" + body * 14 + "</p><h2>实验与结论</h2>")
        from PIL import Image, ImageDraw
        figure = ROOT / ".test-results/word-fixture-figure.png"
        image = Image.new("RGB", (640, 180), "white")
        draw = ImageDraw.Draw(image)
        draw.line([(45, 20), (45, 150), (610, 150)], fill="#333333", width=2)
        draw.line([(45, 45), (120, 80), (190, 105), (280, 125), (410, 137), (600, 143)], fill="#28715b", width=4)
        draw.text((60, 16), "Layout QA: illustrative tracking error", fill="#333333")
        image.save(figure)
        payload["assets"] = [str(figure)]
        payload["html"] = payload["html"].replace("<h2>个人记录</h2>", f'<p><img src="{figure}" width="480" alt="排版验收示意图"></p><h2>个人记录</h2>')
        print(json.dumps(EXPORT.export_note(payload, target, PANDOC), ensure_ascii=False))
    else:
        unittest.main()
