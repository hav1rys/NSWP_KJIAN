import atexit
import hmac
import os
import secrets
import subprocess
import sys
import threading
import webbrowser

from dotenv import dotenv_values, set_key
from flask import Flask, abort, jsonify, redirect, render_template, request, session, url_for

from config_store import ROOT, load_config, save_config

app = Flask(__name__)
app.secret_key = secrets.token_hex(32)
app.config.update(SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Strict",
                  MAX_CONTENT_LENGTH=16 * 1024)
ACCESS_KEY = secrets.token_urlsafe(32)
PORT = 8765
process = None
process_lock = threading.Lock()
LOG = ROOT / "bot.log"


@app.before_request
def protect_panel():
    if request.host not in (f"127.0.0.1:{PORT}", f"localhost:{PORT}"):
        abort(403)
    if request.endpoint == "login":
        return
    if not session.get("authenticated"):
        abort(403)
    if request.method != "GET":
        supplied = request.headers.get("X-CSRF-Token", "")
        if not hmac.compare_digest(supplied, session.get("csrf", "")) or not supplied:
            abort(403)


@app.after_request
def security_headers(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


@app.get("/login")
def login():
    if not hmac.compare_digest(request.args.get("key", ""), ACCESS_KEY):
        abort(403)
    session.clear()
    session["authenticated"] = True
    session["csrf"] = secrets.token_urlsafe(32)
    return redirect(url_for("index"))


@app.get("/")
def index():
    return render_template("index.html", csrf=session["csrf"])


def running():
    return process is not None and process.poll() is None


@app.get("/api/state")
def state():
    env = dotenv_values(ROOT / ".env")
    return jsonify(config=load_config(), running=running(),
                   token_set=bool(env.get("DISCORD_TOKEN") or os.getenv("DISCORD_TOKEN")),
                   exit_code=process.poll() if process is not None else None)


@app.post("/api/config")
def update_config():
    data = request.get_json(silent=True) or {}
    keys = ("guild_id", "application_channel", "members_channel", "voice_lobby")
    config = {}
    for key in keys:
        value = str(data.get(key, "")).strip()
        if value and (not value.isascii() or not value.isdigit() or not 17 <= len(value) <= 20 or int(value) >= 2**64):
            return jsonify(error="ID должны содержать от 17 до 20 цифр."), 400
        config[key] = value
    if not config["application_channel"] or not config["members_channel"]:
        return jsonify(error="Укажи оба текстовых канала."), 400
    token = str(data.get("token", "")).strip()
    if token and (len(token) > 200 or any(c.isspace() for c in token)):
        return jsonify(error="Проверь формат токена."), 400
    with process_lock:
        if running():
            return jsonify(error="Сначала останови бота, чтобы применить настройки."), 409
        if token:
            set_key(str(ROOT / ".env"), "DISCORD_TOKEN", token)
        save_config(config)
    return jsonify(ok=True)


@app.post("/api/start")
def start_bot():
    global process
    with process_lock:
        if running():
            return jsonify(error="Бот уже запущен."), 409
        env = dotenv_values(ROOT / ".env")
        if not (env.get("DISCORD_TOKEN") or os.getenv("DISCORD_TOKEN")):
            return jsonify(error="Сначала сохрани токен бота в настройках."), 400
        child_env = dict(os.environ, PYTHONUTF8="1", PYTHONUNBUFFERED="1")
        if env.get("DISCORD_TOKEN"):
            child_env.pop("DISCORD_TOKEN", None)
        with LOG.open("a", encoding="utf-8") as log:
            process = subprocess.Popen([sys.executable, "-u", str(ROOT / "bot.py")],
                                       cwd=ROOT, env=child_env, stdout=log, stderr=subprocess.STDOUT)
    return jsonify(ok=True)


def stop_process():
    global process
    with process_lock:
        if running():
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


@app.post("/api/stop")
def stop_bot():
    stop_process()
    return jsonify(ok=True)


@app.get("/api/log")
def logs():
    if not LOG.exists():
        return jsonify(log="")
    with LOG.open("rb") as log:
        log.seek(max(0, LOG.stat().st_size - 24000))
        content = log.read().decode("utf-8", errors="replace")
    return jsonify(log=content)


if __name__ == "__main__":
    import logging
    logging.getLogger("werkzeug").disabled = True
    atexit.register(stop_process)
    address = f"http://127.0.0.1:{PORT}/login?key={ACCESS_KEY}"
    print(f"Панель управления: {address}", flush=True)
    threading.Timer(1, lambda: webbrowser.open(address)).start()
    app.run(host="127.0.0.1", port=PORT, debug=False, use_reloader=False)
