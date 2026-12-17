import io
import os
import subprocess
from tempfile import TemporaryDirectory
from pathlib import Path
from PIL import Image, ImageOps
from settings import Invalid


def normalize(data, ext):
    if not data or ext not in ("jpg", "jpeg", "png", "3gp"):
        raise Invalid("Choose a PNG, JPG or 3GP file.")
    try:
        if ext == "3gp":
            import imageio_ffmpeg

            if data[4:8] != b"ftyp" or not data[8:12].lower().startswith(b"3g"):
                raise Invalid("Expected a 3GP video.")
            with TemporaryDirectory() as temp:
                file = Path(temp) / "input.3gp"
                file.write_bytes(data)
                data = subprocess.run(
                    [
                        imageio_ffmpeg.get_ffmpeg_exe(),
                        "-nostdin",
                        "-loglevel",
                        "error",
                        "-protocol_whitelist",
                        "file",
                        "-f",
                        "mov",
                        "-i",
                        str(file),
                        "-frames:v",
                        "1",
                        "-vf",
                        "scale=1600:1600:force_original_aspect_ratio=decrease",
                        "-f",
                        "image2pipe",
                        "-vcodec",
                        "png",
                        "pipe:1",
                    ],
                    check=True,
                    timeout=30,
                    capture_output=True,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                ).stdout
        with Image.open(io.BytesIO(data), formats=("PNG", "JPEG")) as img:
            if img.width * img.height > 40000000:
                raise Invalid("Use an image under 40 megapixels.")
            img.thumbnail((2048, 2048))
            clean = ImageOps.exif_transpose(img).convert("RGB")
            clean.info.clear()
            output = io.BytesIO()
            clean.save(output, format="PNG")
            return output.getvalue()
    except (
        OSError,
        subprocess.SubprocessError,
        Image.DecompressionBombError,
        ValueError,
    ) as exc:
        raise Invalid(
            "Could not read this image or video. Try a smaller PNG, JPG or 3GP."
        ) from exc


def save_photo(path, data):
    temporary = path.with_suffix(".tmp")
    try:
        temporary.write_bytes(data)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
