"""config.toml of mashup, turned into the environment variables the engine reads. A variable already set wins."""
import os
import tomllib

KEYS = {"host": "HOST", "port": "PORT", "data": "MASHUP_DATA", "model": "MASHUP_MODEL",
        "separator": "MASHUP_SEPARATOR", "separator_fallback": "MASHUP_SEPARATOR_FALLBACK",
        "hub_origin": "HUB_ORIGIN", "cookies_from_browser": "MASHUP_COOKIES_FROM_BROWSER"}


def config_path():
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")
    home = os.environ.get("MASHUP_HOME") or os.path.join(base, "mashup")
    return os.environ.get("MASHUP_CONFIG") or os.path.join(os.path.expanduser(home), "config.toml")


def apply(environ=os.environ):
    try:
        with open(config_path(), "rb") as f:
            cfg = tomllib.load(f)
    except FileNotFoundError:
        return
    except (OSError, tomllib.TOMLDecodeError) as error:
        raise SystemExit(f"mashup: cannot read {config_path()}: {error}") from error
    for key, variable in KEYS.items():
        if cfg.get(key) not in (None, "") and not environ.get(variable):
            environ[variable] = str(cfg[key])
