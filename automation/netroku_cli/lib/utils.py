import gzip
import json
from pathlib import Path

def resolve_path(path):
    return Path(__file__).resolve().parents[2] / path


def load_json_file(path: str):
    """Load JSON data from a plain JSON or gzipped JSON file."""
    open_func = gzip.open if str(path).endswith(".gz") else open
    with open_func(path, "rt", encoding="utf-8", errors="replace") as file_obj:
        return json.load(file_obj)


def write_json_file(data, path, compress: bool = False):
    """Write compact JSON to a plain or gzipped file and return the output path."""
    output_path = Path(path)
    if compress and output_path.suffix != ".gz":
        output_path = output_path.with_name(output_path.name + ".gz")

    open_func = gzip.open if compress else open
    with open_func(output_path, "wt", encoding="utf-8", errors="replace") as file_obj:
        json.dump(data, file_obj, separators=(",", ":"))

    return output_path
