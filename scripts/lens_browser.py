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
    page.locator('a[href="/lens/"]').click()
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
        print("PASS live GitHub comparison and export")
    assert not errors, errors
    browser.close()
