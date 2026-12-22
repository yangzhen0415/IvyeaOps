"""Browser test for both task consoles. Intercept every API, including all writes."""
from pathlib import Path
import ast
import sys
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect


def smoke(browser, origin, role, width, screenshots=None):
    context = browser.new_context(viewport={"width": width, "height": 900}, service_workers="block")
    page = context.new_page()
    page.add_init_script("localStorage.setItem('ivyea-tour:/console','1')")
    page.set_default_timeout(11000)
    errors, calls, requests, runs = [], [], [], []
    page.on("pageerror", lambda err: errors.append(str(err)))
    source = Path(__file__).resolve().parents[2] / "server/app/services/operation_skills.py"
    groups = ast.literal_eval(next(n.value for n in ast.parse(source.read_text(encoding="utf-8")).body
                                  if isinstance(n,ast.Assign) and n.targets[0].id == "_GROUPS"))
    items = [dict(name="library/amazon/"+name, category=group, title=title, description=description, personal=False)
             for group, rows in groups.items() for name, title, description in rows]
    user = {"username":"fixture","role":role,"permissions":["skill-hub","console"]}
    def api(route):
        request = route.request
        path = urlsplit(request.url).path
        requests.append(path)
        data = {}
        if path == "/api/auth/me":
            data = user
        elif path == "/api/setup/status":
            data = {"needs_setup": False}
        elif path == "/api/connections":
            data = {"settings":{"assistant_model":"test-model","assistant_provider":"openai"},"configured":{"assistant_api_key":True}}
        elif path == "/api/skill/operations":
            data = items
        elif path == "/api/personal-ops/extensions":
            data = [{"id": key, "title":name,"configured":key!="sorftime","kind":"web" if key=="web" else "mcp","description":"测试数据"}
                    for key,name in [("sif","SIF MCP"),("sellersprite","卖家精灵 MCP"),("sorftime","Sorftime MCP"),("patent","专利查询"),("web","联网搜索")]]
        elif path == "/api/personal-ops/console/document":
            data = {"text":"private rows","chars":12,"truncated":False}
        elif path == "/api/personal-ops/console":
            if request.method == "GET":
                data = {"runs":runs}
            else:
                body = request.post_data_json
                calls.append(body)
                data = {"id":len(calls)}
                runs.insert(0, {**data, "prompt":body["prompt"],"created":100,"status":"ok","result":"已验证结果"})
        elif path == "/api/ivyea-agent/chat/stream":
            calls.append(request.post_data_json)
            route.fulfill(content_type="text/event-stream",body='event: token\ndata: {"text":"已验证结果"}\n\nevent: final\ndata: {"answer":"已验证结果"}\n\n')
            return
        elif path.endswith("/presets") or path.endswith("/pinned"):
            data = []
        elif path == "/api/ivyea-agent/skills":
            data = {"skills":[]}
        route.fulfill(json=data)

    page.route(origin+"/api/**", api)
    def shot(name):
        if screenshots:
            page.screenshot(path=str(Path(screenshots) / f"{role}-{width}-{name}.png"))
    try:
        page.goto(origin + "/skill-hub")
        expect(page.locator(".osh-card")).to_have_count(29, timeout=30000)
        page.locator(".osh-use").first.click()
        expect(page.locator(".cc-operation-tag")).to_contain_text(items[0]["title"], timeout=20000)
        page.locator(".cc-operation-tag").first.click()
        expect(page.locator(".cc-hero-title")).to_be_visible()
        expect(page.locator(".cc-scene")).to_have_count(6)
        box = page.locator(".cc-input").first
        expect(box).to_have_attribute("placeholder", "告诉我你想做什么，输入 / 选择 Skill")
        page.get_by_role("button", name="扩展功能", exact=True).first.click()
        page.get_by_role("button", name="选择 Skill").first.click()
        expect(box).to_have_value("/")
        expect(page.locator(".cc-operation-list [role=option]")).to_have_count(29)
        for ordinary_text in ("$止损", "预算$50", "https://example.org/", "文件 folder/", "比例 1/2"):
            box.fill(ordinary_text)
            expect(page.locator(".cc-operation-menu")).to_have_count(0)
        if role == "admin":
            box.fill("//")
            expect(page.get_by_text("// 命令 · 预设 · 技能 · 场景 · 审批档位")).to_be_visible()
            box.fill("/goal")
            expect(page.get_by_text("目标模式 · 打开")).to_be_visible()
        box.fill("/")
        options = page.locator(".cc-operation-list [role=option]")
        expect(options).to_have_count(29)
        shot("options")
        box.fill("／止损")
        expect(options).to_have_count(1)
        box.fill("/止损")
        expect(options).to_have_count(1)
        box.press("Enter")
        expect(page.locator(".cc-operation-tag")).to_contain_text("PPC 广告止损")
        box.fill("分析美国站「water bottle」")
        page.get_by_role("button", name="扩展功能", exact=True).first.click()
        page.get_by_role("button", name="MCP 工具", exact=True).first.click()
        toggle = page.get_by_role("switch", name="卖家精灵 MCP")
        toggle.click()
        expect(toggle).to_have_attribute("aria-checked","true")
        shot("mcp")
        page.keyboard.press("Escape")
        box.click()
        if role == "user":
            page.locator('.cc-composer input[type=file]').first.set_input_files(
                {"name":"data.csv","mimeType":"text/csv","buffer":b"private rows"})
            expect(page.locator(".cc-doc")).to_have_count(1)
        page.get_by_role("button",name="目标模式").first.click()
        with page.expect_request(lambda r: r.method == "POST" and urlsplit(r.url).path in
                                 ["/api/personal-ops/console", "/api/ivyea-agent/chat/stream"]):
            page.locator(".cc-send").first.click()
        page.wait_for_timeout(500)
        assert calls and calls[0]["operation_skill"] == "library/amazon/ppc-stop-loss",calls
        assert calls[0]["extensions"] == ["sellersprite"]
        assert calls[0]["goal" if role == "user" else "goal_mode"]
        expect(page.locator(".cc-operation-tag")).to_have_count(0)
        if role == "user":
            assert "private rows" in calls[0]["documents"]
            expect(page.locator(".pc-round")).to_contain_text("已验证结果")
            box.fill("继续")
            page.locator(".cc-send").first.click()
            expect(page.locator(".pc-round")).to_have_count(2)
            assert calls[1]["previous_id"] == 1 and not calls[1].get("extensions")
            assert "/api/ivyea-agent/chat/stream" not in requests
        page.goto(origin+"/skill-hub?tab=mcp")
        page.locator(".mcp-tool a").first.click()
        expect(page.locator(".cc-extension-button strong")).to_have_text("1")
        assert not errors,errors
        print(role,width,"card / slash shortcut / MCP / submit / direct extension passed")
    except Exception:
        shot("failure")
        print("page errors",errors)
        raise
    finally:
        context.close()


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        for role in ("user","admin"):
            for width in (1440,390):
                smoke(browser,sys.argv[1],role,width,sys.argv[2] if len(sys.argv)>2 else None)
        browser.close()
