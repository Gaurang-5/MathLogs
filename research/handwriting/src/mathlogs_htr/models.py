from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

@dataclass(frozen=True)
class Hypothesis:
    text: str
    score: float


def choose_device(request):
    import torch

    if request == "auto":
        return "mps" if torch.backends.mps.is_available() else "cpu"
    if request == "mps" and not torch.backends.mps.is_available():
        raise RuntimeError("MPS unavailable. Re-run with --device cpu.")
    return request


class TrOCR:
    def __init__(self, device, beams, path=Path("assets/trocr")):
        import torch
        from transformers import TrOCRProcessor, VisionEncoderDecoderModel

        self.device, self.beams = device, beams
        torch.set_num_threads(4)
        self.processor = TrOCRProcessor.from_pretrained(path, local_files_only=True, use_fast=False)
        self.model = VisionEncoderDecoderModel.from_pretrained(path, local_files_only=True, use_safetensors=True).to(device).eval()

    def predict(self, images):
        import torch

        pixels = self.processor(images=images, return_tensors="pt").pixel_values.to(self.device)
        with torch.inference_mode():
            generated = self.model.generate(
                pixels, num_beams=self.beams, num_return_sequences=self.beams, max_new_tokens=24,
                return_dict_in_generate=True, output_scores=True,
            )
        texts = self.processor.batch_decode(generated.sequences.cpu(), skip_special_tokens=True)
        scores = generated.sequences_scores.cpu().tolist() if self.beams > 1 else [0.0] * len(texts)
        return [[Hypothesis(texts[i+j].strip(), float(scores[i+j])) for j in range(self.beams)]
                for i in range(0, len(texts), self.beams)]


def ctc_greedy(matrix, symbols):
    indices = np.argmax(matrix, axis=1)
    text = "".join(symbols[token] for i, token in enumerate(indices) if token != 0 and (i == 0 or token != indices[i-1]))
    probability = matrix[np.arange(len(indices)), indices]
    return Hypothesis(text, float(np.log(np.maximum(probability, 1e-12)).sum()))


def ctc_beam(matrix, symbols, width=3):
    neg = -np.inf
    beam = {(): (0.0, neg)}
    for frame in np.log(np.maximum(matrix, 1e-12)):
        top = set(np.argsort(frame)[-max(width, 4):].tolist()) | {0}
        next_beam = {}
        for prefix, (blank, emit) in beam.items():
            blank_next, emit_next = next_beam.get(prefix, (neg, neg))
            next_beam[prefix] = (np.logaddexp(blank_next, np.logaddexp(blank, emit) + frame[0]), emit_next)
            for token in sorted(top - {0}):
                repeated = bool(prefix and prefix[-1] == token)
                if repeated:
                    blank_next, emit_next = next_beam[prefix]
                    next_beam[prefix] = (blank_next, np.logaddexp(emit_next, emit + frame[token]))
                new_prefix = prefix + (token,)
                blank_next, emit_next = next_beam.get(new_prefix, (neg, neg))
                addition = blank if repeated else np.logaddexp(blank, emit)
                next_beam[new_prefix] = (blank_next, np.logaddexp(emit_next, addition + frame[token]))
        beam = dict(sorted(next_beam.items(), key=lambda item: (-np.logaddexp(*item[1]), item[0]))[:width])
    return [Hypothesis("".join(symbols[token] for token in prefix), float(np.logaddexp(*prob))) for prefix, prob in beam.items()]


class Paddle:
    def __init__(self, beams, path=Path("assets/paddle")):
        import onnxruntime as ort
        import yaml

        self.beams = beams
        spec = yaml.safe_load((path / "inference.yml").read_text())
        self.symbols = ["", *spec["PostProcess"]["character_dict"], " "]
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(path / "inference.onnx", sess_options=options, providers=["CPUExecutionProvider"])
        self.input = self.session.get_inputs()[0].name

    def predict(self, images):
        arrays = []
        for image in images:
            width = min(320, max(1, int(np.ceil(48 * image.width / image.height))))
            resized = np.asarray(image.resize((width, 48), Image.Resampling.BILINEAR))[:, :, ::-1]
            padded = np.zeros((3, 48, 320), dtype=np.float32)
            padded[:, :, :width] = (resized.transpose(2, 0, 1).astype(np.float32) / 255.0 - 0.5) / 0.5
            arrays.append(padded)
        probability = self.session.run(None, {self.input: np.stack(arrays)})[0]
        if probability.shape[-1] != len(self.symbols):
            raise ValueError(f"Checkpoint vocabulary mismatch: {probability.shape[-1]} != {len(self.symbols)}")
        if self.beams == 1:
            return [[ctc_greedy(sample, self.symbols)] for sample in probability]
        return [ctc_beam(sample, self.symbols, self.beams) for sample in probability]
