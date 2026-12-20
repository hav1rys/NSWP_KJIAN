import json
import os
from pathlib import Path

from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parent
CONFIG_PATH = ROOT / "bot-config.json"
DEFAULTS = {
    "guild_id": "",
    "application_channel": "1571878562988826724",
    "members_channel": "1584190012226797609",
    "voice_lobby": "",
}


def load_config():
    env = dotenv_values(ROOT / ".env")
    config = dict(DEFAULTS)
    config["guild_id"] = os.getenv("GUILD_ID") or env.get("GUILD_ID") or ""
    config["voice_lobby"] = os.getenv("VOICE_LOBBY_ID") or env.get("VOICE_LOBBY_ID") or ""
    if CONFIG_PATH.exists():
        config.update(json.loads(CONFIG_PATH.read_text(encoding="utf-8")))
    return {key: str(config[key]) for key in DEFAULTS}


def save_config(config):
    temporary = CONFIG_PATH.with_suffix(".tmp")
    temporary.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(CONFIG_PATH)
