#!/usr/bin/env python3
"""Write the README banner in both colour schemes: python3 scripts/readme-banner.py"""
from pathlib import Path

SCHEMES = {
    'dark': dict(bg='#0b0c10', edge='#22252f', ink='#f0f1fa', soft='#9599a8', blue='#4b5dff', blue_ink='#7b88ff',
                 red='#ff5a4f', on_red='#0b0c10', glow='.22'),
    'light': dict(bg='#f0f1fa', edge='#d9dbe7', ink='#0b0c10', soft='#5c5f6e', blue='#1a2ffb', blue_ink='#1a2ffb',
                  red='#ff4b3e', on_red='#ffffff', glow='.10'),
}
SERVICES = [('checkout', 150), ('cart', 225), ('cache', 300)]  # top calls the one below; the last one broke
CHAIN_X, PILL_W, PILL_H = 1100, 112, 30

TITLE = 'Sherlog for Jira'
DESC = ('Sherlog for Jira. Three services are red. Only one of them broke. Sherlog names it, shows its evidence, and '
        'checks the fix. A small call chain shows checkout, which calls cart, which calls cache: cache, ringed in blue, '
        'is the cause.')


def chain(c):
    parts = []
    for (_, top), (_, next_top) in zip(SERVICES, SERVICES[1:]):
        parts.append(f'<line x1="{CHAIN_X}" y1="{top + PILL_H}" x2="{CHAIN_X}" y2="{next_top}" stroke="{c["red"]}" stroke-width="2"/>')
        parts.append(f'<text x="{CHAIN_X + 12}" y="{(top + PILL_H + next_top) // 2 + 5}" font-size="13" fill="{c["soft"]}">calls</text>')
    cause_top = SERVICES[-1][1]
    for grow, opacity in ((16, '.35'), (7, '1')):
        parts.append(f'<rect x="{CHAIN_X - PILL_W / 2 - grow}" y="{cause_top - grow}" width="{PILL_W + 2 * grow}" '
                     f'height="{PILL_H + 2 * grow}" rx="{PILL_H / 2 + grow}" fill="none" stroke="{c["blue"]}" '
                     f'stroke-width="2.5" opacity="{opacity}"/>')
    for name, top in SERVICES:
        parts.append(f'<rect x="{CHAIN_X - PILL_W / 2}" y="{top}" width="{PILL_W}" height="{PILL_H}" rx="{PILL_H / 2}" fill="{c["red"]}"/>')
        parts.append(f'<text x="{CHAIN_X}" y="{top + 20}" text-anchor="middle" font-size="14" font-weight="500" fill="{c["on_red"]}">{name}</text>')
    tag_x = CHAIN_X - PILL_W / 2 - 16 - 12 - 76
    parts.append(f'<rect x="{tag_x}" y="{cause_top + 3}" width="76" height="24" rx="12" fill="{c["blue"]}"/>')
    parts.append(f'<text x="{tag_x + 38}" y="{cause_top + 20}" text-anchor="middle" font-size="12.5" font-weight="700" letter-spacing="1.4" fill="#ffffff">CAUSE</text>')
    return '\n'.join(parts)


def banner(c):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="420" viewBox="0 0 1280 420" font-family="system-ui, sans-serif" role="img" aria-labelledby="t d">
<title id="t">{TITLE}</title>
<desc id="d">{DESC}</desc>
<defs><radialGradient id="g" cx="{CHAIN_X}" cy="290" r="300" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="{c['blue']}" stop-opacity="{c['glow']}"/><stop offset="1" stop-color="{c['blue']}" stop-opacity="0"/></radialGradient><clipPath id="c"><rect width="1280" height="420" rx="28"/></clipPath></defs>
<rect width="1280" height="420" rx="28" fill="{c['bg']}"/>
<rect width="1280" height="420" fill="url(#g)" clip-path="url(#c)"/>
<rect x=".5" y=".5" width="1279" height="419" rx="27.5" fill="none" stroke="{c['edge']}"/>
<g transform="translate(76,54.5) scale(1.4)" fill="none" stroke="{c['blue']}"><circle cx="13" cy="13" r="8" stroke-width="4"/><path d="M19 19l8 8" stroke-width="4.5" stroke-linecap="square"/></g>
<text x="137" y="90" font-size="34" font-weight="500" letter-spacing="2.7" fill="{c['ink']}">SHERLOG FOR JIRA</text>
<rect x="888" y="50" width="312" height="56" rx="28" fill="{c['blue']}"/>
<text x="1044" y="87" text-anchor="middle" font-size="26" font-weight="600" fill="#ffffff">A Forge app for Jira</text>
<text font-size="56" letter-spacing="-1.3" fill="{c['ink']}"><tspan x="77" y="202">Three services are red.</tspan><tspan x="77" y="268">Only one of them <tspan fill="{c['blue_ink']}">broke.</tspan></tspan></text>
<text x="82" y="345" font-size="24" font-weight="500" fill="{c['soft']}">Sherlog names it, shows its evidence, and checks the fix.</text>
{chain(c)}
</svg>
'''


if __name__ == '__main__':
    out = Path(__file__).resolve().parent.parent / 'docs' / 'media'
    for name, colours in SCHEMES.items():
        (out / f'banner-{name}.svg').write_text(banner(colours))
        print('wrote', out / f'banner-{name}.svg')
