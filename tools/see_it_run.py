"""Checks everything a visitor is told, against the real thing.

    python tools/see_it_run.py                                     tests, a short proof in both modes, the live taqueria in Chrome,
                                                                   its traces arriving in Boss Bars, the recording page
    python tools/see_it_run.py https://lukascs.github.io/taqueria/   only the published recording page

The Boss Bars part needs that project next to this one (../07-boss-bars or ../boss-bars, or BOSS_BARS=<folder>);
without it that part is skipped and said so. All stacks are their own Compose projects and are removed at the end.
Needs Docker, Playwright and an installed Chrome. Exit code 1 when a check fails.
"""
import functools
import http.server
import json
import os
import pathlib
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import prove  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # the page's check marks must not break a Windows console
PORT = 8191
BASE = f"http://127.0.0.1:{PORT}"
ENV = {**os.environ, "COUNTER_PORT": str(PORT), "RATE": "3", "BOSSBARS_NETWORK": "bossbars-check_raid"}
BOSS_ENV = {**os.environ, "BOARD_PORT": "8107", "GRAFANA_PORT": "3107"}
results = []


def check(name, good, detail=""):
    results.append(bool(good))
    print(("ok   " if good else "FAIL ") + name, detail, flush=True)


def compose(*args, timeout=900):
    return subprocess.run(["docker", "compose", "-p", "taqueria-check", *args], cwd=ROOT, env=ENV, capture_output=True, timeout=timeout)


def boss_bars_folder():
    for folder in [os.environ.get("BOSS_BARS"), ROOT.parent / "07-boss-bars", ROOT.parent / "boss-bars"]:
        if folder and (pathlib.Path(folder) / "compose.yaml").exists():
            return pathlib.Path(folder)
    return None


def port_free(port):
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def get(path, base=BASE):
    with urllib.request.urlopen(base + path, timeout=8) as answer:
        return json.load(answer)


def post(path, body):
    request = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), method="POST")
    try:
        return urllib.request.urlopen(request, timeout=10).status
    except urllib.error.HTTPError as error:
        return error.code


def wait_for(test, seconds, every=1.0):
    started = time.monotonic()
    while time.monotonic() - started < seconds:
        try:
            if test():
                return round(time.monotonic() - started, 1)
        except Exception:
            pass
        time.sleep(every)
    return None


def proofs():
    safe = prove.run("safe", 300)
    check("safe mode: 300 orders through lost answers and crashes, and every book agrees", safe["clean"] and safe["orders"] == 300 and safe["retries"] > 100 and safe["crashes"] >= 5 and safe["moneyOff"] == 0 and safe["stockOff"] == 0,
          f"{safe['retries']} repeated calls, {safe['crashes']} crashes, {safe['delivered']} delivered, {safe['rejected']} undone")
    naive = prove.run("naive", 300)
    check("naive mode: the same trouble charges orders twice (the audit can tell the difference)", not naive["clean"] and naive["chargedTwice"] > 0 and naive["moneyOff"] > 0,
          f"{naive['chargedTwice']} charged twice, money off by {naive['moneyOff']}, {naive['cookedTwice']} cooked twice")


def live(p):
    browser = p.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 1150, "height": 1500})
    problems = []
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.goto(BASE)
    page.wait_for_selector("body[data-mode=live][data-ready=yes]")
    data = lambda key: page.get_attribute("body", f"data-{key}")
    rows = page.locator("#orders .order-row")

    check("the page says it is live and in safe mode", "Live" in page.inner_text("#mode") and "safe mode" in page.inner_text("#mode"))
    check("the last orders are listed with their five steps", rows.count() >= 5 and rows.first.locator(".steps li").count() == 5 and wait_for(lambda: page.locator("#orders .order-row.delivered").count() >= 1, 20) is not None,
          rows.first.inner_text().replace("\n", " | ")[:110])
    check("the pantry table lists five ingredients", page.locator("#stock tr").count() == 5 and "pineapple" in page.inner_text("#stock"))

    page.locator("#qty-pastor").fill("2")
    page.locator("#qty-veggie").fill("1")
    page.locator("#qty-veggie").press("Enter")
    check("an order placed with the keyboard is taken, with its price", wait_for(lambda: "is in: $9,000" in page.inner_text("#ordered"), 10, 0.3) is not None, page.inner_text("#ordered"))
    mine = page.locator(f"#orders .order-row[data-id='{data('mine')}']")
    took = wait_for(lambda: mine.get_attribute("data-state") in ("DELIVERED", "REJECTED"), 20, 0.4)
    # text_content, not inner_text: the page capitalizes taco names with CSS
    check("that order appears in the list and reaches its end", took is not None and "2 pastor, 1 veggie" in mine.text_content(), mine.inner_text().replace("\n", " | ")[:140] if took else "")

    retries = int(data("retries"))
    page.locator("#dial-payments-lost").fill("40")
    page.locator("#dial-payments-lost").press("Tab")
    check("a dial is set through the page", wait_for(lambda: "payments loses 40 %" in page.inner_text("#did"), 10, 0.3) is not None, page.inner_text("#did"))
    took = wait_for(lambda: int(data("retries")) >= retries + 3, 40, 0.5)
    check("with payments losing answers, calls are repeated", took is not None, f"{data('retries')} repeated calls")

    boots = int(data("boots"))
    page.locator("#crash").click()
    took = wait_for(lambda: int(data("boots")) > boots, 30, 0.5)
    check("the orders service is crashed through the page and comes back", took is not None, f"{took} s; " + page.locator("#tiles div").nth(4).inner_text().replace("\n", " | "))

    page.locator("#dial-delivery-business").fill("70")
    page.locator("#dial-delivery-business").press("Tab")
    undone = page.locator("#orders .order-row.rejected", has_text="no rider free")
    took = wait_for(lambda: undone.count() > 0 and "money returned, food written off" in undone.first.inner_text(), 40, 0.5)
    check("an order that finds no rider is undone: money returned, food written off", took is not None, undone.first.inner_text().replace("\n", " | ")[:170] if took else "")
    page.wait_for_timeout(600)
    page.screenshot(path=ROOT / "docs" / "taqueria.png")

    for dial, value in (("#dial-delivery-business", "5"), ("#dial-payments-lost", "0")):
        page.locator(dial).fill(value)
        page.locator(dial).press("Tab")
        page.wait_for_timeout(400)
    orders = int(data("orders"))
    wait_for(lambda: int(data("orders")) >= orders + 10, 30, 0.5)
    audit = get("/api/audit")
    check("after all of that the books agree: nothing charged, cooked or sent twice", audit["clean"] and all(count == 0 for key, count in audit["found"].items() if key != "stuck") and audit["stockOff"] == 0
          and audit["retries"] > retries and page.locator("#found li").count() == 0 and data("clean") == "true", f"{audit['orders']} orders, {audit['retries']} repeated calls, {audit['boots'] - 1} restarts")
    check("the stock tile shows agreement with a mark, not only a colour", "agrees" in page.locator("#tiles div").nth(2).inner_text())

    before = next(row["have"] for row in get("/api/state")["stock"] if row["ingredient"] == "pineapple")
    page.locator("#restock").click()
    took = wait_for(lambda: next(row["have"] for row in get("/api/state")["stock"] if row["ingredient"] == "pineapple") >= before + 150, 10, 0.5)
    check("restocking adds pineapple, and the stock audit still agrees", took is not None and get("/api/audit")["stockOff"] == 0)
    check("nonsense is refused: an unknown dial, a taco that is not on the menu, a negative restock",
          post("/api/dial", {"service": "counter", "kind": "lost", "percent": 50}) == 400 and post("/api/orders", {"items": [{"taco": "pizza", "qty": 1}]}) == 400 and post("/api/restock", {"ingredient": "pineapple", "amount": -5}) == 400)
    proof = page.locator("#proof tr")
    check("the measured comparison shows safe with zeros and naive with orders charged twice", proof.count() == 2 and proof.nth(0).locator("td").nth(3).inner_text() == "0" and proof.nth(0).locator("td").nth(4).inner_text() == "$0"
          and proof.nth(1).locator("td").nth(3).inner_text() != "0", proof.nth(1).inner_text().replace("\t", " | "))
    check("no script errors on the live page", not problems, "; ".join(problems))
    browser.close()


def boss_bars(p):
    names = ["counter", "orders", "pantry", "payments", "kitchen", "delivery"]

    def seen():
        bosses = {boss["name"]: boss for boss in get("/api/state", "http://127.0.0.1:8107")["bosses"]}
        return all(name in bosses and bosses[name]["hp"] is not None for name in names) and bosses

    took = wait_for(seen, 90, 2)
    bosses = seen() if took is not None else {}
    check("Boss Bars shows the six services as bosses, from their traces alone", took is not None, ", ".join(f"{name} {bosses[name]['hp']}" for name in names) if bosses else "")
    if bosses:
        browser = p.chromium.launch(channel="chrome", headless=True)
        page = browser.new_page(viewport={"width": 1150, "height": 1000})
        page.goto("http://127.0.0.1:8107")
        page.wait_for_timeout(3500)
        page.screenshot(path=ROOT / "docs" / "bossbars.png")
        browser.close()
        check("it also learned who calls whom: orders calls the four others, the counter calls orders",
              bosses["orders"]["calls"] == ["delivery", "kitchen", "pantry", "payments"] and bosses["counter"]["calls"] == ["orders"] and bosses["counter"]["calledBy"] == ["customers"], str(bosses["orders"]["calls"]))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def recording(p, url):
    browser = p.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 1150, "height": 1300})
    problems = []
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.goto(url)
    page.wait_for_selector("body[data-mode=recording][data-ready=yes]")
    check("without services the page says it plays a recording of a real run", "Recording" in page.inner_text("#mode") and "recorded on 20" in page.inner_text("#replay-about"), page.inner_text("#replay-about")[:70])
    check("ordering and breaking are switched off", page.locator("button[aria-disabled=true]").count() == 3 and page.locator("#dials input[readonly]").count() == 7 and page.locator("#menu input[readonly]").count() == 3)
    first = page.inner_text("#clock")
    page.wait_for_timeout(2600)
    check("it plays by itself", page.inner_text("#clock") != first, f"second {first} -> {page.inner_text('#clock')}")
    page.locator("#play").click()
    paused = page.inner_text("#clock")
    page.wait_for_timeout(1800)
    check("Pause stops it", page.inner_text("#clock") == paused and page.inner_text("#play") == "Play")
    record = json.loads(page.evaluate("fetch('recording.json').then(r => r.text())"))
    last = len(record["frames"]) - 1
    page.locator("#scrub").focus()
    page.evaluate("(i) => { const s = document.getElementById('scrub'); s.value = i; s.dispatchEvent(new Event('input', { bubbles: true })); }", last - 1)
    page.keyboard.press("ArrowRight")
    end = record["frames"][last]
    check("the slider and the arrow keys reach the end of the run: two crashes and many repeated calls later, the books agree",
          page.inner_text("#clock") == str(last * 2) and end["audit"]["clean"] and end["boots"] >= 3 and end["audit"]["retries"] >= 20 and page.get_attribute("body", "data-clean") == "true"
          and page.locator("#found li").count() == 0 and "books agreed" in page.inner_text("#note"), f"{end['audit']['orders']} orders, {end['audit']['retries']} repeated calls, {end['boots'] - 1} restarts")
    check("the recording holds an order that was undone after cooking", any(order["state"] == "REJECTED" and "waste" in order["undone"] for frame in record["frames"] for order in frame["recent"]))
    check("the measured comparison is on the page", page.locator("#proof tr").count() == 2 and "Measured on 20" in page.inner_text("#proof-about"), page.inner_text("#proof-about")[:90])
    if not url.startswith("https"):
        page.screenshot(path=ROOT / "docs" / "recording.png")
    page.set_viewport_size({"width": 390, "height": 800})
    check("the page fits a phone", page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
    check("no script errors", not problems, "; ".join(problems))
    browser.close()


def main():
    url = sys.argv[1] if len(sys.argv) > 1 else None
    static = None
    started = False
    boss = None
    try:
        with sync_playwright() as p:
            if not url:
                check("ports 8191 and 8107 are free before the start", port_free(PORT) and port_free(8107))
                if not results[-1]:
                    return 1
                started = True
                built = compose("build")
                check("the image builds", built.returncode == 0, built.stderr.decode("utf-8", "replace").strip().splitlines()[-1] if built.returncode else "")
                tests = subprocess.run(["docker", "run", "--rm", "taqueria/services", "node", "--test", "test/*.test.cjs"], capture_output=True, timeout=120)
                said = tests.stdout.decode("utf-8", "replace")
                check("the unit tests pass inside the image (Node 24)", tests.returncode == 0 and "pass 15" in said and "fail 0" in said)
                proofs()
                boss = boss_bars_folder()
                files = ["-f", "compose.yaml"]
                if boss:
                    up = subprocess.run(["docker", "compose", "-p", "bossbars-check", "up", "-d", "--build"], cwd=boss, env=BOSS_ENV, capture_output=True, timeout=900)
                    check("Boss Bars starts next to it", up.returncode == 0, up.stderr.decode("utf-8", "replace").strip().splitlines()[-1] if up.returncode else "")
                    files += ["-f", "compose.bossbars.yaml"]
                else:
                    print("skip Boss Bars is not next to this project: the traces part is not checked")
                up = compose(*files, "up", "-d")
                check("the taqueria starts", up.returncode == 0, up.stderr.decode("utf-8", "replace").strip().splitlines()[-1] if up.returncode else "")
                took = wait_for(lambda: (lambda now: now["ok"] and now["audit"]["orders"] >= 6)(get("/api/state")), 120, 2)
                check("customers are ordering", took is not None, f"{took} s after the start")
                if took is not None:
                    live(p)
                    if boss:
                        boss_bars(p)
                static = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT / "web")))
                threading.Thread(target=static.serve_forever, daemon=True).start()
            recording(p, url or f"http://127.0.0.1:{static.server_address[1]}/")
    finally:
        if static:
            static.shutdown()
        if started:
            compose("down", "-v", "--remove-orphans", timeout=300)
            if boss:
                subprocess.run(["docker", "compose", "-p", "bossbars-check", "down", "-v", "--remove-orphans"], cwd=boss, env=BOSS_ENV, capture_output=True, timeout=300)
            print("stacks removed; ports free again:", port_free(PORT) and port_free(8107))
    print(sum(results), "of", len(results))
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
