"""Extract small personal task attachments in memory, without a shared upload path."""
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

from app.core.errors import ServiceError

MAX_BYTES = 4 * 1024 * 1024
MAX_TEXT = 12000


def extract(name: str, data: bytes) -> dict:
    if not data or len(data) > MAX_BYTES:
        raise ServiceError(413, "附件不能为空，每个文件最多 4 MB")
    ext = Path(name).suffix.lower()
    clipped = False
    try:
        if ext in (".txt", ".md", ".csv", ".json", ".tsv"):
            try:
                text = data.decode("utf-8-sig")
            except UnicodeDecodeError:
                text = data.decode("gb18030")
        elif ext in (".docx", ".xlsx"):
            with ZipFile(BytesIO(data)) as pack:
                if len(pack.filelist) > 1000 or sum(f.file_size for f in pack.filelist) > 16 * 1024 * 1024:
                    raise ServiceError(413, "附件展开后太大，请只保留相关页")
                if ext == ".docx":
                    doc = pack.read("word/document.xml")
                    if b"<!DOCTYPE" in doc or b"<!ENTITY" in doc:
                        raise ValueError()
                    root = ElementTree.fromstring(doc)
                    ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
                    text = "\n".join("".join(t.text or "" for t in p.iter(ns + "t"))
                                     for p in root.iter(ns + "p"))
                else:
                    from app.services.brain_chat_service import _xlsx_to_markdown
                    text, warnings = _xlsx_to_markdown(data)
                    clipped = bool(warnings)
        elif ext == ".pdf":
            from pypdf import PdfReader
            pages = PdfReader(BytesIO(data)).pages
            text = ""
            for i, page in enumerate(pages):
                if i == 20 or len(text) >= MAX_TEXT:
                    clipped = True
                    break
                text += (page.extract_text() or "") + "\n"
        else:
            raise ServiceError(415, "支持 TXT、Markdown、CSV、TSV、JSON、XLSX、Word 和 PDF")
    except ServiceError:
        raise
    except Exception:
        raise ServiceError(422, "读取附件失败，请检查文件格式或取消加密后重试") from None
    text = text.strip()
    if not text or "\x00" in text:
        raise ServiceError(422, "附件没有可读取的文字，请粘贴文本或上传含文字的文件")
    return {"text": text[:MAX_TEXT], "chars": min(len(text), MAX_TEXT),
            "truncated": clipped or len(text) > MAX_TEXT}
