"""Records a real run of the taqueria for the page that has no services behind it.

    docker compose up -d --build
    python tools/record.py              (about 100 seconds; writes web/recording.json)

It reads the counter's state every two seconds while it orders, turns dials and crashes the orders service.
Nothing in the file is made up.
"""
import json
import pathlib
import sys
import time
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8091"
STEP = 2
FRAMES = 48
OUT = pathlib.Path(__file__).resolve().parent.parent / "web" / "recording.json"
PLAN = {
    4: ("/api/orders", {"items": [{"taco": "pastor", "qty": 2}, {"taco": "veggie", "qty": 1}]}, "An order for 2 pastor and 1 veggie was placed by hand."),
    8: ("/api/dial", {"service": "payments", "kind": "lost", "percent": 40}, "From here payments loses 40 % of its answers: the work is done, the answer never arrives. Watch the repeated calls go up."),
    16: ("/api/crash", {}, "The orders service was crashed here. It started again and picked the unfinished orders up."),
    22: ("/api/dial", {"service": "delivery", "kind": "business", "percent": 50}, "From here delivery has no rider for half of the orders: cooked food is written off and the money returned."),
    30: ("/api/crash", {}, "The orders service was crashed a second time."),
    36: ("/api/dial", {"service": "delivery", "kind": "business", "percent": 5}, "Delivery is back to normal."),
    38: ("/api/dial", {"service": "payments", "kind": "lost", "percent": 0}, "Payments answers again. Through all of it the books agreed."),
}


def get():
    with urllib.request.urlopen(BASE + "/api/state", timeout=5) as answer:
        return json.load(answer)


def post(path, body):
    request = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), method="POST")
    with urllib.request.urlopen(request, timeout=10) as answer:
        return json.load(answer)


def main():
    deadline = time.time() + 120
    while True:
        try:
            state = get()
            if state["ok"] and state["audit"]["orders"] >= 6:
                break
        except OSError:
            pass
        if time.time() > deadline:
            sys.exit("the taqueria did not get going within two minutes")
        time.sleep(2)
    frames, notes = [], []
    last_good = state
    tick = time.monotonic()
    for index in range(FRAMES):
        if index in PLAN:
            path, body, text = PLAN[index]
            for _ in range(5):
                try:
                    post(path, body)
                    break
                except OSError:
                    time.sleep(0.3)
            notes.append({"frame": index, "text": text})
            print(f"{index * STEP:3d} s  {text}")
        try:
            last_good = get()
        except OSError:
            pass
        frames.append(last_good)
        tick += STEP
        time.sleep(max(0, tick - time.monotonic()))
    end = frames[-1]["audit"]
    recording = {
        "recordedAt": frames[0]["at"], "stepSeconds": STEP, "playEveryMs": 800,
        "story": "customers order, payments loses answers, the orders service is crashed twice, and for a while half of the orders find no rider.",
        "frames": frames, "notes": notes,
    }
    OUT.write_text(json.dumps(recording, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
    print(f"{len(frames)} frames, {OUT.stat().st_size // 1024} kB; at the end: {end['orders']} orders, {end['retries']} repeated calls, boots {frames[-1]['boots']}, clean {end['clean']}, found {end['found']}")


if __name__ == "__main__":
    main()
