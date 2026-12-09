"""Tiny SVG helpers shared by build.py (plain Python, no dependencies): an opaque white panel (readable in GitHub
light and dark mode), titled zones, boxes, numbered arrows, a legend."""
from html import escape

FONT = "DejaVu Sans, Verdana, Arial, Helvetica, sans-serif"
PUBLIC = ("#fff4dc", "#e08a00")    # reachable from the internet
INTERNAL = ("#e8f6ec", "#2e8b57")  # our code, not directly exposed
EXTERNAL = ("#eef1f6", "#5b6b85")  # a third-party service or a client
STORAGE = ("#e6f0fb", "#2f6fb5")   # stored data
CI = ("#f1ecfa", "#7a5bb5")        # build, test, release
MONEY = ("#fdeaea", "#c0392b")     # payments and money
PLANNED = ("#f6f6f6", "#8a8a8a")   # not built
ZONE = ("#fbfbfb", "#c3c8d0")
CHAR = 6.55                        # average width of one 12 px character, for the fit check
WARN = []


class Svg:
    def __init__(self, name, w, h, title, sub):
        self.name, self.w, self.h = name, w, h
        self.o = []
        a = self.o.append
        a(f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" role="img" aria-label="{escape(title)}">')
        a(f'<title>{escape(title)}</title>')
        a('<defs><marker id="a" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">'
          '<path d="M0,0 L10,5 L0,10 z" fill="context-stroke"/></marker></defs>')
        self.rect(0, 0, w, h, "#ffffff", "#ffffff", rx=0, sw=0)
        self.text(30, 44, title, 28, "bold", "#111")
        self.text(30, 72, sub, 14, "normal", "#444")

    def add(self, s):
        self.o.append(s)

    def text(self, x, y, s, size=12, weight="normal", fill="#222", anchor="start", italic=False):
        st = ' font-style="italic"' if italic else ""
        self.add(f'<text x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" font-weight="{weight}" fill="{fill}" text-anchor="{anchor}"{st}>{escape(s)}</text>')

    def rect(self, x, y, w, h, fill, stroke, dash=False, rx=12, sw=2):
        d = ' stroke-dasharray="8 6"' if dash else ""
        self.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>')

    def zone(self, x, y, w, h, title, sub=None, style=ZONE, dash=False):
        self.rect(x, y, w, h, style[0], style[1], dash=dash, rx=16)
        self.text(x + 16, y + 26, title, 14, "bold", "#333")
        if sub:
            self.text(x + 16, y + 45, sub, 12, "normal", "#555", italic=True)

    def box(self, x, y, w, h, title, lines, style, dash=False, tag=None, size=12):
        self.rect(x, y, w, h, style[0], style[1], dash=dash, rx=10, sw=2.5)
        self.text(x + w / 2, y + 25, title, 14, "bold", "#111", "middle")
        for i, ln in enumerate(lines):
            self.text(x + w / 2, y + 45 + i * 16, ln, size, "normal", "#333", "middle")
            if len(ln) * CHAR * size / 12 > w - 12:
                WARN.append(f"{self.name}: too wide for its box ({w}px): {ln!r}")
        if len(title) * 7.6 > w - 12:
            WARN.append(f"{self.name}: title too wide: {title!r}")
        if 45 + len(lines) * 16 - 6 > h:
            WARN.append(f"{self.name}: too tall for its box ({h}px): {title!r}")
        if tag:
            tw = len(tag) * 6.6 + 16
            self.rect(x + w - tw - 8, y - 11, tw, 22, style[1], style[1], rx=11, sw=1)
            self.text(x + w - tw / 2 - 8, y + 4, tag, 11, "bold", "#fff", "middle")

    def badge(self, cx, cy, n, color="#111"):
        self.add(f'<circle cx="{cx}" cy="{cy}" r="12" fill="{color}"/>')
        self.text(cx, cy + 5, str(n), 13, "bold", "#fff", "middle")

    def label(self, x, y, s, anchor="start", color="#222", size=11):
        # a short word on an arrow, on a white chip so a line never strikes through it
        w = len(s) * CHAR * size / 12 + 8
        x0 = x if anchor == "start" else x - w / 2 if anchor == "middle" else x - w
        self.rect(x0 - 3, y - 12, w, 17, "#ffffff", "#ffffff", rx=4, sw=0)
        self.text(x0 + 1, y, s, size, "normal", color)

    def arrow(self, pts, color="#111", dashed=False, both=False, sw=2.4):
        d = " ".join(f"{x},{y}" for x, y in pts)
        dash = ' stroke-dasharray="9 7"' if dashed else ""
        start = ' marker-start="url(#a)"' if both else ""
        self.add(f'<polyline points="{d}" fill="none" stroke="{color}" stroke-width="{sw}"{dash} marker-end="url(#a)"{start}/>')

    def legend(self, y, items, steps, cols=2, wrap=118, col_w=None, extra_h=0):
        col_w = col_w or (self.w - 60) // cols
        lines_per = []
        for n, s in steps:
            words, line, out = s.split(), "", []
            for wd in words:
                if len(line) + len(wd) + 1 > wrap:
                    out.append(line); line = wd
                else:
                    line = (line + " " + wd).strip()
            out.append(line)
            lines_per.append(out)
        per_col = -(-len(steps) // cols)
        heights = []
        for c in range(cols):
            heights.append(sum(len(l) * 14 + 12 for l in lines_per[c * per_col:(c + 1) * per_col]))
        h = 95 + max(heights) + extra_h
        self.rect(30, y, self.w - 60, h, "#ffffff", "#c3c8d0", rx=14)
        self.text(50, y + 30, "HOW TO READ THIS", 15, "bold", "#111")
        lx = 50
        for label, st, dash in items:
            self.rect(lx, y + 45, 26, 18, st[0], st[1], dash=dash, rx=4)
            self.text(lx + 34, y + 59, label, 12, "normal", "#222")
            lx += len(label) * 6.8 + 70
        for c in range(cols):
            yy = y + 100
            for k in range(c * per_col, min(len(steps), (c + 1) * per_col)):
                n, _ = steps[k]
                x = 50 + c * col_w
                self.badge(x + 12, yy - 4, n)
                for j, ln in enumerate(lines_per[k]):
                    self.text(x + 32, yy + j * 14, ln, 11.5, "normal", "#222")
                yy += len(lines_per[k]) * 14 + 12
        return y + h

    def save(self, path, bottom):
        h = int(bottom + 30)
        s = "\n".join(self.o).replace(f'height="{self.h}" viewBox="0 0 {self.w} {self.h}"', f'height="{h}" viewBox="0 0 {self.w} {h}"', 1)
        s = s.replace(f'<rect x="0" y="0" width="{self.w}" height="{self.h}"', f'<rect x="0" y="0" width="{self.w}" height="{h}"', 1)
        path.write_text(s + "\n</svg>\n", encoding="utf-8")
