"""The proof: the same orders and the same trouble, once with the keys and once without.

    python tools/prove.py              1,000 orders each (about two minutes); writes web/proof.json
    python tools/prove.py 300          a shorter run; prints only

Every service loses 15 % of its answers after doing the work, and the orders service kills itself at 1 % of
its steps. When all orders are finished, the audit over every service's books is read.
Each run is its own Compose project (taqueria-prove) and is removed afterwards.
"""
import datetime
import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = 8291
LOST, CRASH = 0.15, 0.01


def compose(env, *args, timeout=900):
    return subprocess.run(["docker", "compose", "-p", "taqueria-prove", *args], cwd=ROOT, env={**os.environ, **env}, capture_output=True, timeout=timeout)


def get(path):
    with urllib.request.urlopen(f"http://127.0.0.1:{PORT}{path}", timeout=10) as answer:
        return json.load(answer)


def run(mode, orders):
    """One run. Returns the audit, flattened."""
    env = {"MODE": mode, "ORDERS": str(orders), "RATE": "80", "LOST": str(LOST), "CRASH": str(CRASH), "COUNTER_PORT": str(PORT), "PINEAPPLE": "100000"}
    compose(env, "down", "-v", "--remove-orphans")
    try:
        up = compose(env, "up", "-d", "--build")
        if up.returncode:
            raise RuntimeError(up.stderr.decode("utf-8", "replace")[-400:])
        deadline = time.monotonic() + 400
        audit = None
        while time.monotonic() < deadline:
            try:
                audit = get("/api/audit")
                if audit["orders"] >= orders and audit["active"] == 0:
                    break
            except OSError:
                pass  # the orders service is between a crash and its restart
            time.sleep(1)
        else:
            raise RuntimeError(f"the run did not finish: {audit}")
        return {"mode": mode, "orders": audit["orders"], "delivered": audit["delivered"], "rejected": audit["rejected"], "retries": audit["retries"], "crashes": audit["boots"] - 1,
                "chargedTwice": audit["found"]["chargedTwice"], "moneyOff": audit["moneyOff"], "cookedTwice": audit["found"]["cookedTwice"],
                "dispatchedTwice": audit["found"]["dispatchedTwice"], "stockOff": audit["stockOff"], "clean": audit["clean"]}
    finally:
        compose(env, "down", "-v", "--remove-orphans")


def main():
    orders = int(sys.argv[1]) if len(sys.argv) > 1 else 1000
    runs = []
    for mode in ["safe", "naive"]:
        result = run(mode, orders)
        runs.append(result)
        print(f"{mode:5s} orders {result['orders']}  delivered {result['delivered']}  repeated calls {result['retries']}  crashes {result['crashes']}  charged twice {result['chargedTwice']}"
              f"  money off {result['moneyOff']}  cooked twice {result['cookedTwice']}  riders twice {result['dispatchedTwice']}  stock off {result['stockOff']}  clean {result['clean']}", flush=True)
    if len(sys.argv) == 1:
        proof = {"date": datetime.date.today().isoformat(), "orders": orders, "lostPercent": round(LOST * 100), "crashPercent": round(CRASH * 100), "runs": runs}
        (ROOT / "web" / "proof.json").write_text(json.dumps(proof, indent=1) + "\n", encoding="utf-8", newline="\n")
        print("written web/proof.json")
    return 0 if runs[0]["clean"] else 1


if __name__ == "__main__":
    sys.exit(main())
