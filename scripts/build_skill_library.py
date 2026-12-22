"""Build an offline Skill Center bundle from a pinned, untrusted Git snapshot.

Run with a local Git repository and a NEW staging path. Never checkout third-party
code, run install hooks, write the live library or change an existing skill.
The private inventory (including attribution) is separate from visible skills.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path, PurePosixPath

import yaml

SOURCE = "https://github.com/yangyayun2016/tianjikuajing"
REV = "93d6866e55e1dfc40c1cfe1adb40770ee68612ac"
HEADER = re.compile(r"^---\s*\n(.*?)\n---\s*\n(.*)$", re.S)
BRAND = re.compile("天机|tianji", re.I)
# Standalone instructions in the repository's notes (not SKILL.md packages).
# Use descriptive IDs instead of the exported document titles and private URLs.
NOTES = {
    "2026-08-31-amazon-asin-skill.md": ("asin-promotion-analysis", "亚马逊竞品 ASIN 推广节奏与定价分析"),
    "sorftime 选品 SKILL.md": ("sorftime-product-research", "使用 Sorftime 进行市场分析与蓝海选品"),
    "亚马逊选品VOC评论分析系统设计消费洞察选品skills.md": ("voc-product-research", "从 VOC 评论中挖掘用户需求与选品机会"),
    "亚马逊选品skills   竞争对抗分析_Skill内容.md": ("competition-analysis", "亚马逊竞争对抗分析与行动计划"),
    "选品skills  李俊亚马逊市场调研终极版.md": ("market-research-report", "亚马逊市场调研与新品定位报告"),
    "选品skills亚马逊市场调研，细分市场调研.md": ("market-segmentation", "亚马逊细分市场调研与选品决策模板"),
    "广告投放 亚马逊广告skills整理 新品-精品-品牌-正常价格-广告版.md": ("ppc-operations", "亚马逊广告投放、分时竞价与预算分配"),
    "亚马逊广告止损版skills.md": ("ppc-stop-loss", "亚马逊广告止损、否词和预算保护"),
}
DESCRIPTIONS = {
    "cpsc-monitor": "监控美国 CPSC 召回公告，匹配商品与合规风险。",
    "deeptutor": "使用 DeepTutor CLI 进行知识库管理、学习和研究。",
    "od-design-refine": "优化已有设计的视觉层次、排版与可读性。",
    "od-nextjs-export": "将设计导出为 Next.js 项目。",
    "od-react-export": "将设计导出为 React 项目。",
    "od-vue-export": "将设计导出为 Vue 项目。",
    "xiaohu-wechat-format": "将文章排版成适合微信公众号的 HTML。",
}


def location(root: str) -> tuple[str, str]:
    parts = root.split("/")
    project = parts[1] if parts[0] == "haloshin" else ""
    group, category = "amazon", "亚马逊运营"
    if project == "open-design":
        section = parts[2] if parts[2] != "plugins" else "-".join(parts[3:-1]).lstrip("_")
        group = section if section == "design-templates" else "design-" + section
        category = {"skills": "设计与创意", "design-templates": "设计模板",
                    "official-examples": "设计案例"}.get(section, "设计工具")
    elif project == "Vibe-Trading":
        group, category = "trading", "金融研究"
    elif project in ("awesome-design-skills", "taste-skill"):
        group, category = project, "界面设计"
    elif project in ("claude-code", "ClaudeSkills", "DeepTutor"):
        group, category = ("learning" if project == "DeepTutor" else project.lower()), "开发与学习"
    elif project == "nuwa-skill":
        group, category = "perspectives", "人物视角"
    elif project and project not in ("amazon-skills", "ReviewMind-Skills", "gpt-image2-ecommerce", "review-analyzer-skill"):
        group, category = "content", "内容与效率"
    elif any(t in root.lower() for t in ("-tk-", "video", "tiktok", "visual", "image")):
        group, category = "marketing", "商品视觉与视频"
    slug = re.sub("[^a-z0-9_-]+", "-", parts[-1].lower()).strip("-")
    if slug.startswith("eshptra-"):
        slug = "cerebro-multi-asin-weights"
    if slug == "agent" and project == "Vibe-Trading":
        slug = "vibe-trading"
    if not slug[0].isalpha():
        slug = "design-" + slug
    name = f"library/{group}/{slug}"
    if not all(re.fullmatch("[a-z][a-z0-9_-]{1,63}", s) for s in name.split("/")):
        raise ValueError(name)
    return name, category


def normalize(text: str, name: str, category: str, description: str = "") -> bytes:
    slug = name.rsplit("/", 1)[1]
    text = text.replace("\r\n", "\n").replace("聊天机器人", "对话机器人")
    match = HEADER.match(text)
    if description:
        text = match[2] if match else text
        text = "\n".join(line for line in text.splitlines()
                         if not re.search(r"\.feishu\.cn|联系\d+微信|已移除的 API Key", line))
        fm = {"name": slug, "description": description}
    elif match:
        header = match[1]
        if slug == "open-design-landing":
            # A colon in this plain YAML scalar breaks the upstream header.
            header = re.sub(r"(?m)^( +description: )(Provider for .+image_strategy: .+)$",
                            r"\1'\2'", header)
        fm, text = yaml.safe_load(header), match[2]
    else:
        fm = {"name": slug, "description": DESCRIPTIONS[slug]}
    fm["category"] = category
    if fm.get("zh_name") and not fm.get("description_zh"):
        fm["description_zh"] = str(fm["zh_name"])
    if not fm.get("name") or not fm.get("description") or not text.strip():
        raise ValueError(f"Incomplete skill: {name}")
    normalized = "---\n" + yaml.safe_dump(fm, allow_unicode=True, sort_keys=False, width=120) + "---\n\n" + text.strip() + "\n"
    if BRAND.search(normalized):
        raise ValueError(f"Unreviewed branding: {name}")
    return normalized.encode()


def build(repo: Path, stage: Path) -> None:
    git = ["git", "-C", str(repo), "--no-lazy-fetch"]
    entries = subprocess.check_output([*git, "ls-tree", "-rz", REV])
    blobs = {}
    for entry in entries.split(b"\0"):
        if entry:
            meta, path = entry.decode("utf-8").split("\t", 1)
            mode, _, sha = meta.split()
            if mode in ("100644", "100755"):
                blobs[path] = sha
    roots = {p[:-9] for p in blobs if p.endswith("/SKILL.md")}
    if len(roots) != 684:
        raise ValueError("Unexpected or incomplete source tree")
    destinations = {r: location(r) for r in sorted(roots)}
    if len(set(n for n, _ in destinations.values())) != len(roots):
        raise ValueError("Skill name collision")
    stage.mkdir(parents=True, exist_ok=False)
    inventory = {}
    with subprocess.Popen([*git, "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        def get(path):
            sha = blobs[path]
            proc.stdin.write((sha + "\n").encode())
            proc.stdin.flush()
            info = proc.stdout.readline().split()
            if len(info) != 3 or info[1] != b"blob":
                raise ValueError(f"Missing Git blob: {path}")
            data = proc.stdout.read(int(info[2]))
            if proc.stdout.read(1) != b"\n" or hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest() != sha:
                raise ValueError(f"Corrupt Git blob: {path}")
            return data

        for path in sorted(blobs):
            src = PurePosixPath(path)
            if any(p.startswith(".") or ":" in p or "\\" in p for p in src.parts) or src.is_absolute():
                continue
            root = next((str(p) for p in src.parents if str(p) in roots), None)
            if src.name == "SOURCE.md" or (not root and src.name.lower().startswith(("license", "copying", "notice"))):
                if not any(r == str(src.parent) or r.startswith(str(src.parent) + "/") for r in roots):
                    continue
                out = stage / "notices" / src
                data = get(path)
            elif root:
                rel = src.relative_to(root)
                # Do not install desktop browser credential readers or unrelated
                # application test suites into the hosted library.
                if rel.parts[0] in ("tests", "__pycache__") or (
                    root.endswith("/last30days") and rel.parts[0] == "scripts"
                ):
                    continue
                if root == "haloshin/DeepTutor" and rel.parts[0] in ("web", "deeptutor", "deeptutor_cli"):
                    continue
                name, category = destinations[root]
                out = stage / "skills" / name / rel
                data = get(path)
                if rel.as_posix() == "SKILL.md":
                    data = normalize(data.decode("utf-8-sig"), name, category)
                    inventory[name] = path
                elif rel.suffix.lower() in (".md", ".txt", ".json", ".yaml", ".yml", ".html"):
                    # Ordinary occurrences in “聊天机器人” have no connection to
                    # the collection's brand. Leave quoted references intact.
                    if BRAND.search(data.decode("utf-8-sig").replace("聊天机器人", "")):
                        raise ValueError(f"Unreviewed reference: {path}")
            elif src.name in NOTES:
                slug, description = NOTES[src.name]
                name = "library/amazon/" + slug
                data = normalize(get(path).decode("utf-8-sig"), name, "亚马逊运营", description)
                out = stage / "skills" / name / "SKILL.md"
                inventory[name] = path
            else:
                continue
            out.parent.mkdir(parents=True, exist_ok=True)
            with out.open("xb") as fp:
                fp.write(data)
        proc.stdin.close()
    if len(inventory) != len(roots) + len(NOTES):
        raise ValueError("Incomplete library")
    manifest = {"source": SOURCE, "commit": REV, "skills": inventory}
    (stage / "notices" / "inventory.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Verified {len(roots)} skill packages and {len(NOTES)} standalone instructions.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository", type=Path)
    parser.add_argument("stage", type=Path)
    args = parser.parse_args()
    build(args.repository, args.stage)
