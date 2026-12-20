import atexit
import hmac
import os
import secrets
import subprocess
import sys
import threading
import time
import webbrowser
from collections import defaultdict

from dotenv import dotenv_values, set_key, load_dotenv
from flask import Flask, abort, jsonify, redirect, render_template, request, session, url_for

from config_store import ROOT, load_config, save_config

load_dotenv(ROOT / ".env")
HOSTED = bool(os.getenv("PORT") or os.getenv("PANEL_HOSTED") == "1")
PORT = int(os.getenv("PORT") or (3000 if HOSTED else 8765))
PANEL_PASSWORD = os.getenv("PANEL_PASSWORD", "")

app = Flask(__name__)
app.secret_key = secrets.token_hex(32)
app.config.update(SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Strict",
                  SESSION_COOKIE_SECURE=HOSTED, MAX_CONTENT_LENGTH=16 * 1024)
ACCESS_KEY = secrets.token_urlsafe(32)
process = None
process_lock = threading.Lock()
login_attempts = defaultdict(list)
login_lock = threading.Lock()
LOG = ROOT / "bot.log"


@app.before_request
def protect_panel():
    if not HOSTED and request.host not in (f"127.0.0.1:{PORT}", f"localhost:{PORT}"):
        abort(403)
    if request.endpoint in ("login", "health", "static"):
        return
    if not session.get("authenticated"):
        if HOSTED and request.endpoint == "index":
            return redirect(url_for("login"))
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
@app.post("/login")
def login():
    if HOSTED:
        if request.method == "GET":
            return render_template("login.html", error="")
        address = request.remote_addr or "unknown"
        now = time.monotonic()
        with login_lock:
            recent = [t for t in login_attempts[address] if now - t < 60]
            if len(recent) >= 10:
                return render_template("login.html", error="Слишком много попыток. Попробуй через минуту."), 429
            supplied = request.form.get("password", "")
            if not PANEL_PASSWORD or not hmac.compare_digest(supplied.encode(), PANEL_PASSWORD.encode()):
                login_attempts[address] = recent + [now]
                return render_template("login.html", error="Неверный пароль."), 401
            login_attempts.pop(address, None)
    elif not hmac.compare_digest(request.args.get("key", "").encode(), ACCESS_KEY.encode()):
        abort(403)
    session.clear()
    session["authenticated"] = True
    session["csrf"] = secrets.token_urlsafe(32)
    return redirect(url_for("index"))


@app.get("/health")
def health():
    return jsonify(ok=True)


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
    if HOSTED:
        if len(PANEL_PASSWORD) < 12:
            raise SystemExit("Для размещения на хостинге укажи PANEL_PASSWORD (минимум 12 символов).")
        from waitress import serve
        if os.getenv("DISCORD_TOKEN"):
            with app.app_context():
                start_bot()
        print(f"Панель управления слушает 0.0.0.0:{PORT}", flush=True)
        serve(app, host="0.0.0.0", port=PORT, threads=4)
    else:
        address = f"http://127.0.0.1:{PORT}/login?key={ACCESS_KEY}"
        print(f"Панель управления: {address}", flush=True)
        threading.Timer(1, lambda: webbrowser.open(address)).start()
        app.run(host="127.0.0.1", port=PORT, debug=False, use_reloader=False)
