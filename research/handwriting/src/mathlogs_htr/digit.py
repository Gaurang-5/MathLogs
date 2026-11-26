from pathlib import Path

import numpy as np
from PIL import Image
import torch
from torch import nn
from safetensors.torch import load_file

from .models import ctc_beam, ctc_greedy

SYMBOLS = ["", *"0123456789.-"]


def pixels(image):
    gray = image.convert("L").resize((160, 52), Image.Resampling.BILINEAR)
    return torch.from_numpy(1 - np.asarray(gray, dtype=np.float32) / 255).unsqueeze(0)


class DigitCTC(nn.Module):
    def __init__(self):
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(1, 16, 3, padding=1), nn.ReLU(), nn.MaxPool2d(2),
            nn.Conv2d(16, 32, 3, padding=1), nn.ReLU(), nn.MaxPool2d(2),
            nn.Conv2d(32, 48, 3, padding=1), nn.ReLU(), nn.MaxPool2d((3, 1)),
        )
        self.decoder = nn.Sequential(nn.Linear(48 * 4, 96), nn.ReLU(), nn.Linear(96, len(SYMBOLS)))

    def forward(self, images):
        x = self.features(images).permute(0, 3, 1, 2).flatten(2)
        return self.decoder(x)


class DigitOCR:
    def __init__(self, device, beams, path):
        if path is None:
            raise ValueError("Provide a .safetensors digit checkpoint")
        self.device, self.beams = device, beams
        torch.set_num_threads(4)
        self.model = DigitCTC().to(device)
        self.model.load_state_dict(load_file(Path(path)))
        self.model.eval()

    def predict(self, images):
        with torch.inference_mode():
            distribution = self.model(torch.stack([pixels(image) for image in images]).to(self.device)).softmax(-1).cpu().numpy()
        if self.beams == 1:
            return [[ctc_greedy(sample, SYMBOLS)] for sample in distribution]
        return [ctc_beam(sample, SYMBOLS, self.beams) for sample in distribution]
