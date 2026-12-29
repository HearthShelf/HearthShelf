"""Builds the English speech model Read+Listen downloads (docs/read-listen.md).

Source:  NVIDIA stt_en_citrinet_256_ls, CC-BY 4.0
         https://huggingface.co/nvidia/stt_en_citrinet_256_ls
Result:  one model.onnx plus the config.json and vocab.txt that go with it.

    uv venv && uv pip install onnx==1.24.0 numpy pyyaml
    python convert.py stt_en_citrinet_256_ls.nemo out/

What changes: the sound preparation becomes part of the model, and its answers
come out as letters. The original answers in word pieces ("ing"), which the
aligner cannot match against text; it can match letters. The trained weights are
unchanged. The same input always gives the same bytes, so the checksums pinned in
server/lib/readAlongTool.js can be checked by running this again.
"""

import collections
import hashlib
import io
import json
import pathlib
import pickle
import sys
import tarfile
import zipfile

import numpy as np
import onnx
import yaml
from onnx import TensorProto, helper, numpy_helper

SOURCE_SHA256 = "a00c8fb75a2bcc37271275293bce950863e4e069d43f6cf193d42fcf605aa21c"
CREDIT = (
    "Citrinet 256 (stt_en_citrinet_256_ls) by NVIDIA, licensed CC-BY 4.0 "
    "(https://creativecommons.org/licenses/by/4.0/). "
    "https://huggingface.co/nvidia/stt_en_citrinet_256_ls "
    "Changed by HearthShelf: converted to ONNX, sound preparation built in, "
    "output given as letters instead of word pieces."
)

SAMPLE_RATE = 16000
HOP = 160
FFT = 512
WINDOW = 400
# The aligner's alphabet. It adds the word separator itself, so nothing here
# ever produces entry 0.
LETTERS = ["\u2581"] + [chr(ord("a") + i) for i in range(26)] + ["'"]
BLANK = "<blk>"


def read_checkpoint(archive):
    """The weights as numpy arrays. A checkpoint is a pickle, which can run any
    code it likes, so only what a plain table of numbers needs is allowed."""
    raw = archive.extractfile("./model_weights.ckpt").read()
    files = zipfile.ZipFile(io.BytesIO(raw))
    root = files.namelist()[0].split("/")[0]
    dtypes = {"FloatStorage": np.float32, "LongStorage": np.int64}

    def rebuild(storage, offset, size, stride, *_):
        key, dtype = storage
        flat = np.frombuffer(files.read(f"{root}/data/{key}"), dtype=dtype)
        steps = tuple(s * flat.itemsize for s in stride)
        return np.lib.stride_tricks.as_strided(flat[offset:], tuple(size), steps).copy()

    class Restricted(pickle.Unpickler):
        def find_class(self, module, name):
            if name in dtypes:
                return dtypes[name]
            if name.startswith("_rebuild_tensor"):
                return rebuild
            if name == "OrderedDict":
                return collections.OrderedDict
            raise pickle.UnpicklingError(f"refused {module}.{name}")

        def persistent_load(self, pid):
            return pid[2], np.dtype(pid[1])

    return Restricted(io.BytesIO(files.read(f"{root}/data.pkl"))).load()


class Graph:
    def __init__(self, weights):
        self.weights = weights
        self.used = set()
        self.nodes = []
        self.tensors = []

    def take(self, key):
        self.used.add(key)
        return self.weights[key]

    def const(self, name, value, dtype=np.float32):
        array = np.ascontiguousarray(value, dtype=dtype).reshape(np.shape(value))
        self.tensors.append(numpy_helper.from_array(array, name))
        return name

    def op(self, kind, inputs, output, **attrs):
        self.nodes.append(helper.make_node(kind, inputs, [output], name=output, **attrs))
        return output

    def conv(self, x, key, norm=None, stride=1):
        """A convolution, with the batch normalisation after it folded in."""
        weight = self.take(f"{key}.weight")
        bias = self.take(f"{key}.bias") if f"{key}.bias" in self.weights else None
        if norm:
            scale = self.take(f"{norm}.weight") / np.sqrt(self.take(f"{norm}.running_var") + 1e-3)
            bias = self.take(f"{norm}.bias") - self.take(f"{norm}.running_mean") * scale
            weight = weight * scale[:, None, None]
        width = weight.shape[2]
        inputs = [x, self.const(f"{key}.w", weight)]
        if bias is not None:
            inputs.append(self.const(f"{key}.b", bias))
        return self.op(
            "Conv",
            inputs,
            key,
            kernel_shape=[width],
            pads=[width // 2, width // 2],
            strides=[stride],
            group=weight.shape[0] if weight.shape[1] == 1 and width > 1 else 1,
        )


def add_sound_preparation(g):
    """Samples to normalised log-mel features. The aligner has already applied
    pre-emphasis and padding. The Fourier transform is written as a convolution
    with windowed cosines and sines."""
    window = np.zeros(FFT)
    edge = (FFT - WINDOW) // 2
    window[edge : edge + WINDOW] = g.take("preprocessor.featurizer.window")
    bins = FFT // 2 + 1
    phase = 2 * np.pi * np.outer(np.arange(bins), np.arange(FFT)) / FFT
    waves = np.concatenate([np.cos(phase), np.sin(phase)]) * window
    mel = g.take("preprocessor.featurizer.fb")[0]

    x = g.op("Conv", ["signal", g.const("waves", waves[:, None, :])], "stft",
             kernel_shape=[FFT], strides=[HOP])
    x = g.op("Mul", [x, x], "squared")
    x = g.op("MatMul", [g.const("mel", np.concatenate([mel, mel], axis=1)), x], "mel_power")
    x = g.op("Log", [g.op("Add", [x, g.const("log_floor", 2.0**-24)], "mel_floored")], "log_mel")

    centred = g.op("Sub", [x, g.op("ReduceMean", [x], "mean", axes=[2], keepdims=1)], "centred")
    total = g.op("ReduceSum", [g.op("Mul", [centred, centred], "deviation"), g.const("time", [2], np.int64)],
                 "deviation_sum", keepdims=1)
    count = g.op("Cast", [g.op("Gather", [g.op("Shape", [x], "shape"), "time"], "frames", axis=0)],
                 "frames_float", to=TensorProto.FLOAT)
    count = g.op("Sub", [count, g.const("one", 1.0)], "frames_less_one")
    spread = g.op("Sqrt", [g.op("Div", [total, count], "variance")], "spread")
    spread = g.op("Add", [spread, g.const("spread_floor", 1e-5)], "spread_floored")
    return g.op("Div", [centred, spread], "features")


def add_citrinet(g, x, config):
    """The network itself, returning word piece probabilities and how many
    feature frames each answer covers."""
    reduction = 1
    for n, block in enumerate(config["encoder"]["jasper"]):
        base = f"encoder.encoder.{n}"
        entry = x
        repeat = block["repeat"]
        stride = block["stride"][0]
        reduction *= stride
        if block["dilation"][0] != 1 or (stride != 1 and repeat > 1 and not block.get("stride_last")):
            raise SystemExit(f"block {n} is laid out in a way this script does not know")
        for r in range(repeat):
            at = r * 5
            x = g.conv(x, f"{base}.mconv.{at}.conv", stride=stride if r == repeat - 1 else 1)
            x = g.conv(x, f"{base}.mconv.{at + 1}.conv", norm=f"{base}.mconv.{at + 2}")
            if r < repeat - 1:
                x = g.op("Relu", [x], f"{base}.relu.{r}")
        # Squeeze and excite: weigh each channel by the whole clip's average.
        fc = f"{base}.mconv.{(repeat - 1) * 5 + 3}.fc"
        y = g.op("ReduceMean", [x], f"{base}.average", axes=[2], keepdims=0)
        y = g.op("MatMul", [y, g.const(f"{fc}.0.w", g.take(f"{fc}.0.weight").T)], f"{fc}.0")
        y = g.op("Relu", [y], f"{fc}.1")
        y = g.op("MatMul", [y, g.const(f"{fc}.2.w", g.take(f"{fc}.2.weight").T)], f"{fc}.2")
        y = g.op("Unsqueeze", [g.op("Sigmoid", [y], f"{fc}.3"), "time"], f"{base}.weight")
        x = g.op("Mul", [x, y], f"{base}.weighted")
        if block["residual"]:
            skip = g.conv(entry, f"{base}.res.0.0.conv", norm=f"{base}.res.0.1", stride=stride)
            x = g.op("Add", [x, skip], f"{base}.sum")
        x = g.op("Relu", [x], f"{base}.out")
    x = g.conv(x, "decoder.decoder_layers.0")
    return g.op("Softmax", [x], "pieces", axis=1), reduction


def spell(piece):
    """A word piece as letter indexes. None is a gap, needed between doubled
    letters because a repeated answer means one long letter."""
    if piece.startswith("["):
        return []
    out = []
    for letter in piece.removeprefix("##"):
        if letter not in LETTERS:
            continue
        index = LETTERS.index(letter)
        if out and out[-1] == index:
            out.append(None)
        out.append(index)
    return out


def add_letters(g, pieces, vocabulary, reduction):
    """Spread each word piece's probability over the frames it covers, one letter
    per frame. Whatever is left over is the chance of no letter."""
    spelled = [spell(p) for p in vocabulary] + [[]]
    longest = max(reduction, *map(len, spelled))
    kernel = np.zeros((len(spelled), len(LETTERS), longest))
    for piece, letters in enumerate(spelled):
        for frame, letter in enumerate(letters):
            if letter is not None:
                kernel[piece, letter, frame] = 1

    x = g.op("ConvTranspose", [pieces, g.const("spelling", kernel)], "spelled",
             strides=[reduction], kernel_shape=[longest])
    if longest > reduction:
        cut = [g.const("cut_from", [0], np.int64), g.const("cut_to", [reduction - longest], np.int64)]
        x = g.op("Slice", [x, *cut, "time"], "spelled_cut")
    # Long pieces run into the next one, so a frame can add up to more than 1.
    total = g.op("ReduceSum", [x, g.const("classes", [1], np.int64)], "letters_sum", keepdims=1)
    limit = g.op("Max", [total, "one"], "letters_limit")
    letters = g.op("Div", [x, limit], "letters")
    blank = g.op("Sub", ["one", g.op("Div", [total, limit], "letters_share")], "blank")
    x = g.op("Concat", [letters, blank], "answers", axis=1)
    x = g.op("Log", [g.op("Add", [x, g.const("answer_floor", 1e-6)], "answers_floored")], "log_answers")
    g.op("Transpose", [x], "logprobs", perm=[0, 2, 1])


def main():
    source, out = map(pathlib.Path, sys.argv[1:3])
    if hashlib.sha256(source.read_bytes()).hexdigest() != SOURCE_SHA256:
        raise SystemExit("this is not the version of the model the script was written for")
    archive = tarfile.open(source)
    config = yaml.safe_load(archive.extractfile("./model_config.yaml").read())
    vocabulary = config["decoder"]["vocabulary"]

    g = Graph(read_checkpoint(archive))
    pieces, reduction = add_citrinet(g, add_sound_preparation(g), config)
    add_letters(g, pieces, vocabulary, reduction)
    unused = [k for k in g.weights if k not in g.used and not k.endswith("num_batches_tracked")]
    if unused:
        raise SystemExit(f"weights left over: {unused[:5]}")

    classes = len(LETTERS) + 1
    graph = helper.make_graph(
        g.nodes,
        "citrinet256-letters",
        [helper.make_tensor_value_info("signal", TensorProto.FLOAT, ["batch", 1, "samples"])],
        [helper.make_tensor_value_info("logprobs", TensorProto.FLOAT, ["batch", "frames", classes])],
        g.tensors,
        doc_string=CREDIT,
    )
    model = helper.make_model(
        graph, opset_imports=[helper.make_opsetid("", 17)], producer_name="hearthshelf", doc_string=CREDIT
    )
    model.ir_version = 8
    onnx.checker.check_model(model, full_check=True)

    out.mkdir(parents=True, exist_ok=True)
    (out / "model.onnx").write_bytes(model.SerializeToString(deterministic=True))
    (out / "vocab.txt").write_text(
        "".join(f"{t} {i}\n" for i, t in enumerate([*LETTERS, BLANK])), encoding="utf8", newline="\n"
    )
    # Named after the one letter-based layout the aligner knows; it reads the
    # real shape from the other fields.
    fields = {
        "architecture": "quartznet15x5",
        "sampleRate": SAMPLE_RATE,
        "melBins": config["preprocessor"]["features"],
        "windowSamples": WINDOW,
        "samplesPerFrame": HOP,
        "blank": classes - 1,
        "classes": classes,
    }
    (out / "config.json").write_text(json.dumps(fields) + "\n", encoding="utf8", newline="\n")
    for name in ("model.onnx", "config.json", "vocab.txt"):
        data = (out / name).read_bytes()
        print(name, len(data), hashlib.sha256(data).hexdigest())


if __name__ == "__main__":
    main()
