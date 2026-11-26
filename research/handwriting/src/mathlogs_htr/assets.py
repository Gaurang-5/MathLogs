import argparse
import hashlib
import json
from pathlib import Path
import tomllib
from urllib.parse import quote
from urllib.request import urlopen

def config():
    return tomllib.loads(Path("configs/experiment.toml").read_text())

def fetch_fonts(spec, root):
    revision = spec["revision"]
    root.mkdir(parents=True, exist_ok=True)
    for variant in ("train", "validation", "test"):
        for entry in spec[variant]:
            family, filename = entry.split("/")
            for name in (filename, "OFL.txt"):
                destination = root / family / name
                if destination.exists():
                    continue
                destination.parent.mkdir(parents=True, exist_ok=True)
                url = f"https://raw.githubusercontent.com/google/fonts/{revision}/ofl/{family}/{quote(name)}"
                with urlopen(url, timeout=30) as response:
                    destination.write_bytes(response.read())

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("items", nargs="+", choices=["fonts", "paddle", "trocr"])
    args = parser.parse_args()
    spec = config()
    for item in args.items:
        root = Path("assets") / item
        if item == "fonts":
            fetch_fonts(spec["fonts"], root)
        else:
            from huggingface_hub import snapshot_download

            model = spec["models"][item]
            snapshot_download(model["repo"], revision=model["revision"], allow_patterns=model["files"], local_dir=root)
        files = {str(p.relative_to(root)): hashlib.file_digest(p.open("rb"), "sha256").hexdigest()
                 for p in sorted(root.rglob("*")) if p.is_file() and ".cache" not in p.parts and p.name != "sha256.json"}
        (root / "sha256.json").write_text(json.dumps(files, indent=2) + "\n")

if __name__ == "__main__":
    main()
