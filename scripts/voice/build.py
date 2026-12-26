"""Rebuild the shipped model with uv run scripts/voice/build.py [local .onnx]."""

# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "onnx==1.24.0", "onnxruntime==1.32.0", "ziglang==0.17.1"]
# ///
import hashlib
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort

source = Path(__file__).resolve().parent
target = source.parents[1] / "src/player/voice/dpdfnet.wasm"
model = "https://huggingface.co/Ceva-IP/DPDFNet/resolve/dd6818d00f50c836fed43a6243ebe49116de5964/onnx/dpdfnet2_48khz_hr.onnx"
digest = "7f0575a5cec0ba4ffd8f8bd657e06d007e4ccdd955d76faab922b9d3291dc14b"
data = (
    Path(sys.argv[1]).read_bytes() if len(sys.argv) > 1 else urllib.request.urlopen(model, timeout=90).read()
)
if hashlib.sha256(data).hexdigest() != digest:
    raise SystemExit("Unexpected DPDFNet2 model")


def table(name, values):
    return f"static const float {name}[] = {{" + ",".join(float(x).hex() + "f" for x in values) + "};\n"


with tempfile.TemporaryDirectory() as tmp:
    folder = Path(tmp)
    graph = folder / "network.onnx"
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    options.optimized_model_filepath = str(graph)
    session = ort.InferenceSession(data, options, providers=["CPUExecutionProvider"])
    meta = session.get_modelmeta().custom_metadata_map
    onnx.save(onnx.shape_inference.infer_shapes(onnx.load(graph), data_prop=True), graph)
    subprocess.run([sys.executable, source / "onnx2c.py", graph, folder], check=True)

    # The second half of the synthesis window overlaps the first half of the next one.
    phase = np.arange(960) * (np.pi / 960)
    window = np.sin(np.pi / 2 * np.sin(phase + np.pi / 1920) ** 2)
    initial = [float(n) for key in ("erb_norm_init", "spec_norm_init") for n in meta[key].split(",")]
    (folder / "tables.h").write_text(
        table("initial", initial)
        + table("window", window)
        + table("cosine", np.cos(phase * 2))
        + table("sine", -np.sin(phase * 2))
    )
    subprocess.run(
        [
            sys.executable,
            "-m",
            "ziglang",
            "cc",
            "-target",
            "wasm32-freestanding",
            "-std=gnu23",
            "-O3",
            "-ffast-math",
            "-msimd128",
            "-mbulk-memory",
            "-nostdlib",
            "-Wl,--no-entry,--strip-all",
            "-I",
            str(source),
            "-I",
            tmp,
            f"--embed-dir={tmp}",
            str(source / "voice.c"),
            "-o",
            str(target),
        ],
        check=True,
    )
target.chmod(0o644)
print(target.name, target.stat().st_size, hashlib.sha256(target.read_bytes()).hexdigest())
