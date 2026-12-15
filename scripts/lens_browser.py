"""Optional Playwright checks against npm start. Set LENS_LIVE=1 to read GitHub."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

with sync_playwright() as playwright:
    config = {}
    if os.getenv("LENS_CHROMIUM"):
        config["executable_path"] = os.environ["LENS_CHROMIUM"]
    if os.getenv("LENS_PROXY"):
        config["proxy"] = {"server": os.environ["LENS_PROXY"], "bypass": "127.0.0.1"}
    browser = playwright.chromium.launch(**config)
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto("http://127.0.0.1:" + os.getenv("PORT", "5173") + "/")
    page.locator('nav a[href="#mcp"]').click()
    pinned = "a" * 40

    def public_handoff(route):
        payload = route.request.post_data_json
        if payload.get("op") != "builtin":
            route.continue_()
            return
        message = payload["message"]
        result = {
            "server/discover": {"supportedVersions": ["2026-07-28"], "capabilities": {"tools": {}}},
            "tools/list": {"tools": [{"name": "project_handoff", "annotations": {"readOnlyHint": True}}]},
            "tools/call": {"structuredContent": {
                "repository": "acme/tools", "source": "Public GitHub API",
                "retrievedAt": "2026-12-15T00:00:00Z", "openItemsRead": 0, "issues": [],
                "commits": [{"sha": pinned, "subject": "public test", "url": "https://github.com/acme/tools/commit/" + pinned}],
            }},
        }[message["method"]]
        route.fulfill(json={"id": message["id"], "jsonrpc": "2.0", "result": result})

    page.route("**/api", public_handoff)
    page.locator("#publicRepo").fill("acme/tools")
    page.locator('button[value="project_handoff"]').click()
    with page.expect_popup() as popup:
        page.get_by_role("link", name="Review aaaaaaaa").click(timeout=5000)
    lens = popup.value
    lens.locator("#check-issue-482").wait_for(timeout=6000)
    assert lens.locator("#target").input_value() == pinned
    assert lens.locator("#repo").input_value() == "acme/tools"
    assert "fictional example" in lens.locator("#message").inner_text()
    lens.close()
    page.locator("#publicRepo").fill("other/tools")
    assert not page.get_by_role("link", name="Review aaaaaaaa").count()
    page.unroute("**/api")
    print("PASS public revision handoff and invalidation")
    page.locator('nav a[href="/lens/"]').click()
    page.locator("#check-issue-482").wait_for()
    for width in (1366, 768, 375, 320):
        page.set_viewport_size({"width": width, "height": 860})
        assert page.locator("body").evaluate("e => e.scrollWidth <= innerWidth"), width
        page.locator("#about").click()
        assert page.locator("#help").is_visible()
        page.keyboard.press("Escape")
        page.locator("#check-issue-482").press("Space")
        assert page.locator("#status").inner_text() == "Review"
        page.locator("#check-Data").check()
        page.locator("#check-Access").check()
        assert page.locator("#status").inner_text() == "Ready for sign-off"
        page.locator("#note").fill("Review <b>markup</b> as plain text")
        page.locator("#preview").click()
        report = page.locator("#text").inner_text()
        assert "Source assessment: Hold" in report and "What-if only:" in report
        assert "<b>markup</b>" in report and not page.locator("#text b").count()
        with page.expect_download() as pending:
            page.locator("#save").click()
        assert Path(pending.value.path()).read_text() == report
        page.locator("#close").click()
        page.once("dialog", lambda dialog: dialog.dismiss())
        page.locator("#sample").click()
        assert page.locator("#note").input_value()
        page.locator("#reset").click()
        assert page.locator("#status").inner_text() == "Hold"
        page.locator("#note").fill("")
        if os.getenv("LENS_SCREENSHOTS"):
            page.screenshot(path=f"/tmp/review-{width}.png", full_page=True)
        print("PASS", width, "px, scenario, keyboard, notes and download")
    page.locator("#repo").fill("invalid")
    page.locator("#run").click()
    assert "Still showing" in page.locator("#message").inner_text()
    page.locator("#repo").fill("RafalW3bCraft/account-desk")
    page.route("https://api.github.com/**", lambda route: route.abort())
    page.locator("#run").click()
    page.locator("#run:enabled").wait_for()
    assert "Still showing" in page.locator("#message").inner_text()
    page.unroute("https://api.github.com/**")
    print("PASS bad input and network failure")
    # A PR with a failed head and a merge that has no results yet.
    base, head, merge = ("b" * 40, "c" * 40, "d" * 40)
    mode = "missing"

    def handle(route):
        path = route.request.url.split("/repos/acme/tools/")[-1]
        if path == "pulls/17":
            body = {"number": 17, "merged": True, "base": {"sha": base},
                    "head": {"sha": head}, "merge_commit_sha": merge}
        elif path == f"compare/{base}...{merge}":
            body = {"ahead_by": 1, "behind_by": 0,
                    "files": [{"filename": "migration.sql", "additions": 3, "deletions": 0}]}
        elif path.startswith("issues?"):
            body = []
        elif path == "actions/runs/44/attempts/2/jobs?per_page=100":
            if mode == "quota":
                route.fulfill(status=429, headers={"Access-Control-Allow-Origin": "*"})
                return
            body = {"total_count": 3, "jobs": [
                {"id": job, "name": f"Python {job}", "run_id": 44, "run_attempt": 2,
                 "status": "completed", "conclusion": "failure", "head_sha": merge,
                 "steps": [{"number": 3, "name": "Cleanup" if job == 15 else "Test <b>code</b>",
                            "status": "completed", "conclusion": "failure"}]}
                for job in (13, 14, 15)]}
        elif path.startswith("actions/") and merge in path and mode in ("failure", "quota"):
            body = {"total_count": 1, "workflow_runs": [
                {"id": 44, "head_sha": merge, "run_attempt": 2, "name": "QA",
                 "status": "completed", "conclusion": "failure"}]}
        elif path.startswith("actions/"):
            body = {"total_count": 0, "workflow_runs": []}
        elif "/check-runs?" in path:
            sha = path.split("/")[1]
            if sha == merge and mode == "outage":
                route.abort()
                return
            rows = [] if sha == merge and mode == "missing" else [
                {"head_sha": sha, "id": 29, "status": "completed",
                 "conclusion": "failure" if sha == head else mode, "name": "Build <b>example</b>"}
            ]
            body = {"total_count": len(rows), "check_runs": rows}
        elif "/status?" in path:
            body = {"sha": path.split("/")[1], "total_count": 0, "statuses": []}
        else:
            raise AssertionError(path)
        route.fulfill(json=body, headers={"Access-Control-Allow-Origin": "*"})

    page.route("https://api.github.com/**", handle)
    page.locator("#repo").fill("https://github.com/acme/tools/pull/17")
    page.locator("#repo").press("Enter")
    page.locator("#ci").wait_for()
    assert page.locator("#status").inner_text() == "Verification missing"
    assert page.locator(".revision").last.locator("strong").inner_text() == "Hold"
    page.locator("#check-Data").check()
    page.locator("#note").fill("Retain this note")
    page.once("dialog", lambda dialog: dialog.dismiss())
    page.locator("#tryPr").press("Enter")
    assert page.locator("#repo").input_value() == "https://github.com/acme/tools/pull/17"
    assert page.locator("#changed").is_hidden()
    page.locator("#repo").fill("invalid")
    assert "acme/tools at dddddddd" in page.locator("#selection").inner_text()
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator("#run").click()
    page.locator("#run:enabled").wait_for()
    assert "Still showing" in page.locator("#message").inner_text()
    assert page.locator("#changed").is_visible()
    page.locator("#preview").press("Enter")
    assert "Checks for " + merge in page.locator("#text").inner_text()
    page.keyboard.press("Escape")
    page.locator("#restore").press("Enter")
    assert page.locator("#repo").input_value() == "https://github.com/acme/tools/pull/17"
    assert page.locator("#repo").evaluate("e => e === document.activeElement")
    assert page.locator("#changed").is_hidden()
    assert page.locator("#note").input_value() == "Retain this note"
    assert page.locator("#check-Data").is_checked()
    print("PASS cancelled example, failed comparison and restored inputs")
    for mode, expected in [("failure", "Hold"), ("quota", "Hold"), ("outage", "Evidence incomplete"),
                           ("success", "Review")]:
        page.locator("#refresh").press("Enter")
        page.locator("#refresh:enabled").wait_for()
        assert page.locator("#status").inner_text() == expected, (mode, page.locator("#report").inner_text()[:900])
        assert page.locator("#note").input_value() == "Retain this note"
        assert page.locator("#check-Data").is_checked()
        if mode == "failure":
            assert page.locator(".failures li:visible").count() == 1
            page.get_by_text("Other failed steps (1)").press("Enter")
            assert page.locator(".failures li:visible").count() == 2
            assert not page.locator(".failures b").count()
            assert "Test <b>code</b> · 2 jobs" in page.locator(".failures").inner_text()
            assert page.locator(".failures li a").first.get_attribute("href").endswith("/job/13#step:3:1")
            page.locator("#team summary").press("Enter")
            draft = page.locator("#draft")
            assert "Retain this note" not in draft.input_value() and head not in draft.input_value()
            assert "Hold" in draft.input_value() and "Test <b>code</b>" in draft.input_value()
            for width in (1366, 320):
                page.set_viewport_size({"width": width, "height": 820})
                assert page.locator("body").evaluate("e => e.scrollWidth <= innerWidth")
            draft.fill("Owner reviewing")
            page.locator("#copyDraft").press("Enter")
            page.locator("#draftStatus:not(:empty)").wait_for()
            page.once("dialog", lambda dialog: dialog.dismiss())
            page.locator("#refresh").press("Enter")
            assert draft.input_value() == "Owner reviewing"
            page.locator("#preview").press("Enter")
            assert page.locator("#text").evaluate("e => document.activeElement === e")
            page.keyboard.press("End")
            assert page.locator("#text").evaluate("""e => new Promise(resolve => {
                const start = performance.now();
                function check() {
                    if (e.scrollTop > 0 || performance.now() - start > 3000) resolve(e.scrollTop > 0);
                    else requestAnimationFrame(check);
                }
                check();
            })""")
            audit = page.locator("#text").inner_text()
            assert "Owner reviewing" not in audit and "Retain this note" in audit
            assert "/job/14#step:3:1" in audit
            page.keyboard.press("Escape")
            page.once("dialog", lambda dialog: dialog.accept())
        elif mode == "quota":
            assert "quota" in page.locator(".failures").inner_text()
            assert "Owner reviewing" not in draft.input_value()
            assert "incomplete" in draft.input_value()
        else:
            assert not page.locator(".failures").count()
    page.locator("#check-tests").check()
    assert page.locator("#status").inner_text() == "Visible checks passed"
    page.locator(".revision > details > summary").first.press("Enter")
    assert "<b>example</b>" in page.locator("#evidence").inner_text()
    assert page.locator("body").evaluate("e => e.scrollWidth <= innerWidth")
    page.locator("#preview").click()
    output = page.locator("#text").inner_text()
    assert "Source assessment: Review" in output and "What-if only: Visible checks passed" in output
    assert "Checks for " + merge in output and "Earlier PR revision · context only" in output
    assert "Checks for " + head in output and "Retain this note" in output
    page.keyboard.press("Escape")
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator("#sample").click()
    page.unroute("https://api.github.com/**")
    page.locator("#repo").fill("RafalW3bCraft/account-desk")
    print("PASS PR head isolation, outage, pinned refresh, recovery and export")
    if os.getenv("LENS_LIVE"):
        page.set_viewport_size({"width": 1366, "height": 920})
        page.locator("#target").fill(os.getenv("LENS_TARGET", ""))
        page.locator("#run").click()
        page.locator("#run:enabled").wait_for(timeout=66000)
        print(page.locator("#message").inner_text())
        assert page.locator("#mode").inner_text().lower() == "github"
        assert page.locator("#diff").get_attribute("href").startswith(
            "https://github.com/RafalW3bCraft/account-desk/compare/")
        print(page.locator("#numbers").inner_text(), page.locator("#status").inner_text())
        page.locator("#preview").click()
        assert page.locator("#diff").get_attribute("href") in page.locator("#text").inner_text()
        page.locator("#close").click()
        print("PASS live GitHub comparison and export")
    if os.getenv("LENS_PORTABLE"):
        # Load the standalone file without the Account Desk server or a network.
        page.context.set_offline(True)
        page.goto(Path(os.environ["LENS_PORTABLE"]).resolve().as_uri())
        page.locator("#check-issue-482").wait_for(timeout=8000)
        assert page.locator("#desk").get_attribute("href").endswith("/tree/buildathon/fireworks-release-lens")
        page.locator("#check-issue-482").press("Space")
        assert page.locator("#status").inner_text() == "Review"
        page.locator("#reset").click()
        page.locator("#preview").press("Enter")
        with page.expect_download() as pending:
            page.locator("#save").click()
        assert "FICTIONAL SAMPLE" in Path(pending.value.path()).read_text()
        page.keyboard.press("Escape")
        page.context.set_offline(False)
        print("PASS portable offline demo and sample download")
    if os.getenv("LENS_LIVE_PR"):
        page.set_viewport_size({"width": 375, "height": 820})
        page.locator("#tryPr").click()
        page.locator("#run:enabled").wait_for(timeout=66000)
        assert "032189da" in page.locator("#range").inner_text()
        assert "fc914a25" in page.locator("#evidence").inner_text()
        print("Live PR", page.locator("#evidence").inner_text())
        if os.getenv("LENS_SCREENSHOTS"):
            page.locator("#ci").screenshot(path="/tmp/lens-ci.png")
        if page.locator(".failures summary").count():
            page.locator(".failures summary").first.press("Enter")
            assert page.locator(".failures li:visible").count() > 1
        page.locator(".revision > details > summary").first.click()
        assert page.locator("body").evaluate("e => e.scrollWidth <= innerWidth")
        page.locator("#preview").click()
        with page.expect_download() as pending:
            page.locator("#save").click()
        output = Path(pending.value.path()).read_text()
        assert "Checks for 032189da" in output and "Checks for fc914a25" in output
        for href in page.locator(".failures a").evaluate_all("links => links.map(a=>a.href)"):
            assert href in output
        print("PASS live PR and downloaded evidence")
    assert not errors, errors
    browser.close()
