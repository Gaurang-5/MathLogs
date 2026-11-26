#!/usr/bin/env python3
"""Generate only fictional fixed-register images. Requires ImageMagick and macOS fonts."""
import json
from html import escape
from pathlib import Path
import subprocess

OUT = Path(__file__).resolve().parents[1] / 'tests' / 'fixtures' / 'bulk-register'
FONTS = Path('/System/Library/Fonts/Supplemental')
PEOPLE = [
    ('S01', 'Amina Vale'), ('S02', 'Amira Vale'), ('S03', 'Jon Bell'), ('S04', 'Jon Bell'),
    ('S05', 'Léa Chen'), ('S06', 'Sana Rao'), ('S07', 'Noor Reed'), ('S08', 'Kai Rowan'),
    ('S09', 'Arjun Lake'), ('S10', 'Mira Sen'), ('S11', 'Ira Sen'), ('S12', 'Sam Finch'),
]
BY_ID = dict(PEOPLE)
SHEETS = [
    ('clear', 'Bradley Hand Bold.ttf', '#164676', [], [
        (1, 'S01', 'Amina Vale', 'S01', '12.5', 'read'),
        (2, 'S05', 'Léa Chen', '', '0', 'read'),
        (3, 'S03', 'Jon Bell', '', '19', 'read'),
        (5, 'S06', 'Sana Rao', '', '', 'blank'),
        (7, 'S08', 'Kai Rowan', 'S08', '20', 'read'),
    ]),
    ('sideways', 'Chalkboard.ttc', '#702452', ['-rotate', '90'], [
        (1, 'S02', 'Amira Vale', '', '13', 'read'),
        (3, 'S04', 'Jon Bell', 'S04', '1.5', 'read'),
        (4, 'S07', 'N. Reed', '', '16', 'read'),
        (8, 'S09', 'Arjun Lake', '', '25', 'invalid'),
    ]),
    ('dim-distance', 'ChalkboardSE.ttc', '#433747', ['-resize', '78%', '-brightness-contrast', '-27x-12'], [
        (1, 'S12', 'Sam Finch', '', '4', 'read'),
        (2, 'S06', 'Sana Rao', 'S06', '7.5', 'read'),
        (7, 'S01', 'Amina Vale', '', '10', 'read'),
        (10, 'S11', 'Ira Sen', '', '0', 'read'),
    ]),
    ('blue-blur', 'Chalkduster.ttf', '#1b3977', ['-blur', '0x1.6', '-rotate', '180'], [
        (1, 'S05', 'Lea Chen', '', '3', 'read'),
        (3, 'S09', 'Arjun Lake', '', '9   14', 'uncertain'),
        (6, 'S10', 'Mira Sen', '', '18.5', 'read'),
        (7, 'S11', 'Ira Sen', '', '', 'blank'),
    ]),
    ('skew', 'Bradley Hand Bold.ttf', '#404b25', ['-virtual-pixel', 'white', '-distort', 'Perspective', '0,0 20,25 819,0 778,2 819,1159 815,1150 0,1159 3,1110'], [
        (1, 'S08', 'Kai Rowan', '', '6', 'read'),
        (2, 'S03', 'Jon Bell', 'S03', '14', 'read'),
        (4, 'S02', 'Amra Vale', '', '10', 'read'),
        (6, 'S12', '', 'S12', '20', 'read'),
        (10, 'S09', 'Arjun Lake', 'S09', '-1', 'invalid'),
    ]),
    ('partial', 'Chalkboard.ttc', '#4e312a', [], [
        (2, 'S10', 'Mira Sen', '', '14', 'read'),
        (4, 'S04', 'Jon Bell', '', '8', 'read'),
        (5, 'S01', 'Amina Vale', '', '17   11', 'uncertain'),
        (8, 'S12', 'Sam Finch', '', '', 'blank'),
    ]),
]

def text(x, y, value, size, fill='#242424'):
    return f'<text x="{x}" y="{y}" font-size="{size}" fill="{fill}">{escape(value)}</text>'

def render(name, font, ink, transforms, rows):
    pieces = ['<svg xmlns="http://www.w3.org/2000/svg" width="820" height="1160">', '<rect width="820" height="1160" fill="white"/>']
    for x, y, size in [(50, 50, 36), (770, 50, 28), (770, 1110, 22), (50, 1110, 16)]:
        pieces.append(f'<rect x="{x-size/2}" y="{y-size/2}" width="{size}" height="{size}" fill="black"/>')
    pieces += [text(88, 125, 'MathLogs marks register', 34), text(88, 168, 'Synthetic arithmetic exam', 23),
               text(88, 204, 'Batch: Fictional A     Maximum marks: 20', 18)]
    for x, label in [(88, 'Row'), (155, 'Student name'), (445, 'Roll / Student ID'), (610, 'Marks')]:
        pieces.append(text(x+8, 263, label, 17))
    for x in (88, 155, 445, 610, 742):
        pieces.append(f'<path d="M{x} 239 V1008" stroke="#424242" stroke-width="2"/>')
    for offset in range(11):
        y = 278 + offset * 73
        pieces.append(f'<path d="M88 {y} H742" stroke="#424242" stroke-width="2"/>')
        if offset < 10:
            pieces.append(text(108, y+42, str(offset+1), 17))
    for row, _, written, identifier, score, status in rows:
        y = 278 + (row-1)*73 + 45
        pieces += [text(172, y, written, 25, ink), text(463, y, identifier, 23, ink), text(622, y, score, 23, ink)]
        if status == 'uncertain':
            pieces.append(f'<path d="M624 {y-14} l32 11 m-30 2 l29 -15" stroke="{ink}" stroke-width="2.7"/>')
    pieces.append('</svg>')
    command = ['magick', '-font', str(FONTS / font), 'svg:-', *transforms, '-strip', f'PNG24:{OUT / (name + ".png")}']
    subprocess.run(command, input=''.join(pieces).encode(), check=True)
    return {'file': name + '.png', 'font': font, 'imageTransforms': transforms, 'rows': [
        {'row': r, 'studentId': sid, 'writtenName': label, 'identifier': key, 'scoreText': score, 'state': status}
        for r, sid, label, key, score, status in rows
    ]}

def main():
    OUT.mkdir(exist_ok=True, parents=True)
    manifest = {
        'template': 'MathLogs register v1',
        'provenance': 'Fictional records rendered with handwriting-style system fonts. No human writing, photos, or student records were collected.',
        'maxMarks': 20,
        'roster': [{'id': sid, 'identifier': sid, 'name': name} for sid, name in PEOPLE],
        'sheets': [render(*sheet) for sheet in SHEETS],
    }
    (OUT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')

if __name__ == '__main__':
    main()
