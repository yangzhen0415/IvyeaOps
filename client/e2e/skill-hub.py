"""Run with Python + Playwright + Chrome. No credentials, real API or user files."""
import os
from pathlib import Path
import socket
import subprocess
from time import sleep
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright


def smoke(browser, origin):
    user = {"role": "user", "username": "fixture", "permissions": ["skill-hub"]}
    api_paths, errors = [], []
    skills = [
        {"name": f"group/skill-{i:04}", "category": "选品与市场" if i < 6 else "广告与推广", "description": f"例子 {i}",
         "title": f"推广分析 {i}", "personal": False,
         "source": "system", "editable": False, "updated_at": "2025-03-01T00:00:00Z"}
        for i in range(2003)
    ]

    def api(route):
        request = route.request
        url = urlsplit(request.url)
        path = unquote(url.path)
        api_paths.append(path)
        response = {}
        if path == "/api/auth/me":
            response = user
        elif path == "/api/setup/status":
            response = {"needs_setup": False}
        elif path == "/api/skill/operations":
            # Only 29 of the full library's 2,003 records belong in the operations tab.
            response = skills[:29] + [s for s in skills if s["personal"]]
        elif path == "/api/personal-ops/extensions":
            response = [{"id": "sorftime", "kind": "mcp", "title": "Sorftime MCP",
                         "description": "商品数据", "configured": True}]
        elif path == "/api/skill/list":
            query = parse_qs(url.query)
            offset = int(query["offset"][0])
            response = {"skills": skills[offset:offset + int(query["limit"][0])], "total": len(skills)}
        elif path.startswith("/api/skill/item/"):
            item = next(s for s in skills if s["name"] == path[len("/api/skill/item/"):])
            response = {**item, "content_body": "Example instructions", "frontmatter": {}, "linked_files": []}
        elif path in ("/api/skill/import/local", "/api/skill/import/github"):
            if path.endswith("local"):
                assert b'filename="SKILL.md"' in request.post_data_buffer
                name = "local-example"
            else:
                assert request.post_data_json == {"repo": "owner/repo", "branch": "master", "subdir": "skills/example"}
                name = "github-example"
            skills.append({**skills[0], "name": name, "title": name, "personal": True, "editable": True, "source": "user"})
            response = {"imported_name": name}
        elif path in ("/api/skill/trash", "/api/skill-tools/pinned", "/api/skill-tools/runs"):
            response = []
        elif path == "/api/skill-tools/list":
            response = {"tools": [{**skills[-1], "inputs": [], "has_execution": False}], "categories": {}}
        elif path == "/api/skill/agent-sync":
            response = {"count": len(skills), "domains": ["group"]}
        elif path == "/api/ivyea-agent/skills":
            response = {"skills": []}
        route.fulfill(json=response)

    context = browser.new_context()
    page = context.new_page()
    page.set_default_timeout(15000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route(origin + "/api/**", api)
    page.add_init_script("localStorage.setItem('ivyea-tour:/capabilities','1')")
    page.add_init_script("navigator.clipboard.writeText = async text => { window.testCopy = text }")
    page.goto(origin + "/skill-hub")
    expect(page.get_by_role("heading", name="扩展功能")).to_be_visible(timeout=60000)
    expect(page.locator(".osh-card")).to_have_count(29)
    expect(page.locator(".osh-use")).to_have_count(0)
    expect(page.get_by_role("link", name="高级管理")).to_have_count(0)
    page.get_by_role("button", name="选品与市场").click()
    expect(page.locator(".osh-card")).to_have_count(6)
    page.get_by_role("button", name="全部", exact=True).click()
    page.get_by_placeholder("搜索技能名称或用途").fill("例子 28")
    expect(page.locator(".osh-card")).to_have_count(1)
    page.locator(".osh-title").click()
    expect(page.locator(".sks-detail")).to_contain_text("只读")
    expect(page.locator(".sks-detail")).not_to_contain_text("快照")
    expect(page.locator(".sks-detail")).not_to_contain_text("打开运行页")
    page.get_by_role("button", name="复制内容").click()
    expect(page.get_by_text("已复制", exact=True)).to_be_visible()
    assert page.evaluate("window.testCopy") == "Example instructions"
    page.keyboard.press("Escape")
    expect(page.locator(".sks-detail")).to_have_count(0)
    page.get_by_role("button", name="管理技能").click()
    expect(page.get_by_role("link", name="高级管理")).to_have_count(0)
    page.get_by_role("button", name="本地导入").click()
    page.get_by_label("技能文件").set_input_files({
        "name": "SKILL.md", "mimeType": "text/markdown", "buffer": b"---\nname: local-example\n---\nHello",
    })
    page.get_by_role("button", name="导入", exact=True).click()
    expect(page.locator(".sks-detail")).to_contain_text("local-example")
    expect(page.locator(".sks-detail")).to_contain_text("保存")
    expect(page.locator(".sks-detail")).not_to_contain_text("快照")
    page.locator(".sks-detail").get_by_role("button", name="关闭").click()
    expect(page.locator(".osh-card")).to_have_count(1)
    page.get_by_role("button", name="管理技能").click()
    page.get_by_role("button", name="从 GitHub 导入").click()
    page.locator("#skill-repo").fill("https://github.com/owner/repo/blob/master/skills/example/SKILL.md")
    page.get_by_role("button", name="导入", exact=True).click()
    expect(page.locator(".sks-detail")).to_contain_text("github-example")
    page.keyboard.press("Escape")
    expect(page.locator(".osh-card")).to_have_count(2)
    page.get_by_role("button", name="管理技能").click()
    page.get_by_role("link", name="我的回收站").click()
    expect(page.get_by_text("回收站是空的")).to_be_visible()
    page.get_by_role("tab", name="MCP 工具").click()
    expect(page.get_by_text("Sorftime MCP", exact=True)).to_be_visible()
    expect(page.locator(".osh-card")).to_have_count(0)
    page.goto(origin + "/capabilities?tab=skills&name=github-example")
    expect(page.locator(".sks-detail")).to_contain_text("github-example")
    assert "/skill-hub" in page.url
    assert not any(p in ("/api/skill/agent-sync", "/api/skill/settings", "/api/skill/snapshots",
                         "/api/ivyea-agent/skills", "/api/skill-tools/pinned", "/api/skill/list") for p in api_paths)

    user["permissions"].extend(["tools", "console"])
    page.reload()
    page.get_by_role("link", name="打开运行页").click()
    expect(page.locator("textarea").first).to_be_visible()
    expect(page.get_by_text("删除工具")).to_have_count(0)
    page.goto(origin + "/skill-hub")
    expect(page.locator(".osh-use")).to_have_count(29)
    expect(page.locator(".osh-use").first).to_have_attribute("href", "/console?operationSkill=group%2Fskill-0000")
    page.set_viewport_size({"width": 390, "height": 844})
    for selector in (".content", ".osh-library"):
        assert page.locator(selector).evaluate("(el) => el.scrollWidth <= el.clientWidth + 1")
    page.locator(".osh-title").first.click()
    expect(page.locator(".sks-detail")).to_contain_text("只读")
    page.keyboard.press("Escape")
    page.set_viewport_size({"width": 1300, "height": 860})
    user["permissions"] = []
    api_paths.clear()
    page.goto(origin + "/skill-hub")
    expect(page.get_by_text("当前账号尚未开通「Skill 中心」")).to_be_visible()
    expect(page.locator(".nfx-code")).to_have_count(0)
    expect(page.locator('a[href="/skill-hub"]')).to_have_count(0)
    assert "/api/skill/operations" not in api_paths

    user["role"] = "admin"
    page.goto(origin + "/skill-hub")
    expect(page.get_by_role("heading", name="扩展功能")).to_be_visible()
    expect(page.locator(".osh-use")).to_have_count(29)
    page.get_by_role("tab", name="我的技能").click()
    expect(page.locator(".osh-card")).to_have_count(2)
    page.get_by_role("button", name="管理技能").click()
    page.get_by_role("link", name="高级管理").click()
    expect(page.get_by_role("tab", name="保留策略")).to_be_visible()
    expect(page.locator(".sksx-count")).to_contain_text("2005")
    expect(page.locator(".sks-list-row")).to_have_count(36)
    page.get_by_role("button", name="下一页").click()
    page.get_by_placeholder("搜技能名或说明").fill("例子 2002")
    expect(page.locator(".sks-list-row")).to_have_count(1)
    assert "/capabilities?" in page.url
    assert not errors, errors
    context.close()


if __name__ == "__main__":
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    process = subprocess.Popen(
        ["node", "node_modules/vite/bin/vite.js", "--port", str(port), "--strictPort"],
        cwd=Path(__file__).resolve().parents[1],
    )
    try:
        for _ in range(100):
            try:
                with urlopen(origin, timeout=1):
                    break
            except OSError:
                sleep(0.1)
        with sync_playwright() as p:
            chrome = p.chromium.launch(channel=os.environ.get("CHROME_CHANNEL", "chrome"))
            smoke(chrome, origin)
            chrome.close()
            print("Skill hub smoke test passed")
    finally:
        process.terminate()
        process.wait(timeout=10)
