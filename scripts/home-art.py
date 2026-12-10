#!/usr/bin/env python3
"""Draws the landing page's art as flat SVG: the hero's star field (site/stars.svg) and the footer sunrise, sun and
rolling hills, as layers in site/footer/.

Each footer layer is its own file so the page can move them at different depths (parallax). Everything is flat fill:
no gradients, blur or shadow. Run from the repo root: python3 scripts/home-art.py. The output is deterministic.
"""
import math
import random
from pathlib import Path

W, H = 1440, 480
OUT = Path(__file__).resolve().parent.parent / "site" / "footer"

SUN = "#F9C77A"
FAR = ["#F5BE93", "#F0A97E"]
MID = ["#E8926F", "#DE8266", "#D2735E"]
HILL_BACK, HILL_FRONT = "#654862", "#5A3D57"
NEAR = "#34253A"


def smooth(points):
    """Catmull-Rom through the points, as cubic Bezier segments."""
    d = f"M{points[0][0]:.1f} {points[0][1]:.1f}"
    for i in range(len(points) - 1):
        p0 = points[max(i - 1, 0)]
        p1, p2 = points[i], points[i + 1]
        p3 = points[min(i + 2, len(points) - 1)]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6)
        d += f" C{c1[0]:.1f} {c1[1]:.1f} {c2[0]:.1f} {c2[1]:.1f} {p2[0]:.1f} {p2[1]:.1f}"
    return d


def ridge(fn, x0=-20, x1=W + 20, step=24):
    pts = [(x, fn(x)) for x in range(x0, x1 + 1, step)]
    return smooth(pts) + f" L{x1} {H + 2} L{x0} {H + 2} Z", fn


def waves(base, parts):
    return lambda x: base + sum(a * math.sin(2 * math.pi * f * x / W + p) for a, f, p in parts)


def svg(body):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" preserveAspectRatio="xMidYMax slice">'
            f"{body}</svg>\n")


def stars():
    """Crisp white dots, thickest at the top and thinning towards the horizon. Mostly 1px, a few a little larger."""
    rng = random.Random(27)
    sw, sh = 1600, 640
    dots = []
    for _ in range(190):
        x = rng.uniform(0, sw)
        y = sh * rng.random() ** 1.7
        r = rng.choice([0.6] * 6 + [0.8] * 3 + [1.1, 1.4])
        o = 0.95 - 0.55 * (y / sh) * rng.uniform(0.6, 1.0)
        dots.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill-opacity="{o:.2f}"/>')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {sw} {sh}" preserveAspectRatio="xMidYMin slice">'
            f'<g fill="#fff">{"".join(dots)}</g></svg>\n')


def main():
    (OUT.parent / "stars.svg").write_text(stars())
    OUT.mkdir(parents=True, exist_ok=True)

    (OUT / "sun.svg").write_text(svg(f'<circle cx="928" cy="208" r="58" fill="{SUN}"/>'))

    far = [
        ridge(waves(214, [(16, 1.2, 0.4), (10, 2.7, 1.9), (5, 5.3, 0.7)])),
        ridge(waves(240, [(18, 1.6, 2.6), (9, 3.4, 0.3), (5, 6.1, 1.2)])),
    ]
    (OUT / "far.svg").write_text(svg("".join(f'<path fill="{c}" d="{d}"/>' for c, (d, _) in zip(FAR, far))))

    mid = [
        ridge(waves(272, [(20, 1.1, 1.3), (11, 2.9, 2.2), (5, 5.7, 0.1)])),
        ridge(waves(306, [(24, 0.9, 3.4), (12, 2.3, 0.8), (6, 5.0, 2.9)])),
        ridge(waves(342, [(26, 1.0, 0.2), (12, 2.6, 2.7), (6, 4.6, 1.5)])),
    ]
    (OUT / "mid.svg").write_text(svg("".join(f'<path fill="{c}" d="{d}"/>' for c, (d, _) in zip(MID, mid))))

    # Two plum hillsides: the right one further back, rising to the right; the left one in front, falling away.
    def back_fn(x):
        t = min(max((x - 620) / 820, 0), 1)
        return 470 - 200 * (t ** 0.75) + 8 * math.sin(x / 90)

    def front_fn(x):
        t = min(max(x / 1000, 0), 1)
        return 286 + 180 * (t ** 1.35) + 8 * math.sin(x / 110)

    back_d, _ = ridge(back_fn, 560, W + 20, 16)
    front_d, _ = ridge(front_fn, -20, 1060, 16)
    (OUT / "hills.svg").write_text(svg(f'<path fill="{HILL_BACK}" d="{back_d}"/><path fill="{HILL_FRONT}" d="{front_d}"/>'))

    # The nearest roll, in the footer band's colour, so the scene runs into the links below it.
    near_d, _ = ridge(waves(436, [(16, 0.8, 1.0), (9, 1.9, 2.4)]))
    (OUT / "near.svg").write_text(svg(f'<path fill="{NEAR}" d="{near_d}"/>'))
    for f in [OUT.parent / "stars.svg", *sorted(OUT.glob("*.svg"))]:
        print(f"{f.name}: {f.stat().st_size} bytes")


if __name__ == "__main__":
    main()
