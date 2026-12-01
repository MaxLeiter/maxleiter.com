"""Cuts the font files the site serves from the two committed Geist subsets.

framework/assets/fonts.ts subsets Geist by codepoint into
app/fonts/Geist{Sans,Mono}-subset.woff2. This does what that tool cannot:

GeistSans-400, -600, -700. Every page sets prose at 400 and most never embolden
it, so the weights are separate static files and only 400 is preloaded.

GeistMono-core. Still variable, because every page has a bold mono title. It
keeps the ligatures in LIGATURES and drops the other sixty.

GeistMono-symbols. The characters only diagrams and the calculator use, plus
the ones Geist lacks. It has ─ │ ┌ └ ├ ▲ ▼ but not ┐ ┘ ┤ ┬ ┴ ┼ ► ◄, so a
diagram took those from whatever system font the browser picked, at another
width and stroke, and its lines stopped meeting. Geist's own box glyphs are
overlapping rectangles cut from two bars, so the missing six are cut from the
same bars with the same weight variation; the pointers are ▲'s extent laid on
the ─ bar's centre line, so a line runs into the tip.

Also writes cut.json: the symbol codepoints, which fonts.ts serves that face
for, and the hashes of the subsets, which the build checks. Rerun whenever the
build says so:

    uv run --with fonttools --with brotli --with skia-pathops scripts/cut-fonts.py
"""

import hashlib
import json
from pathlib import Path

from fontTools import subset
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables.TupleVariation import TupleVariation
from fontTools.varLib.instancer import OverlapMode, instantiateVariableFont

FONTS = Path(__file__).resolve().parent.parent / 'app/fonts'
SANS = FONTS / 'GeistSans-subset.woff2'
MONO = FONTS / 'GeistMono-subset.woff2'

SANS_WEIGHTS = (400, 600, 700)

# A sequence left out renders as its separate characters.
LIGATURES = {
    SANS: 'ff fi fl tt -> <-'.split(),
    MONO: '-- --- ... != !== == === => -> <- <= >= <> </> ~> ??'.split(),
}

# Geist Mono has these; they move out of the core file.
SYMBOLS = [ord(c) for c in '®°‚„™←↑↓↩─│┌└├▲▼']

# Each glyph as bars. `h` is ─ (full width), `left` is ─ stopping at the far
# edge of │ -- the mirror of the arm Geist's ┌ draws -- and `v`, `down`, `up`
# are │ whole, below the ─ bar's top, and above its bottom, which is how ┌ and
# └ cut it.
GLYPHS = {
    0x2510: ('down', 'left'),  # ┐
    0x2518: ('up', 'left'),  # ┘
    0x2524: ('v', 'left'),  # ┤
    0x252C: ('h', 'down'),  # ┬
    0x2534: ('h', 'up'),  # ┴
    0x253C: ('h', 'v'),  # ┼
}

# Pointers, not triangles: as long as ▲ is wide and two thirds as tall, which
# is a pointer's shape in the fonts diagrams fell back to. They do not vary.
POINTERS = {0x25BA: 'right', 0x25C4: 'left'}  # ► ◄


def bounds(font, glyph):
    glyf = font['glyf']
    coords = glyf[glyph].getCoordinates(glyf)[0]
    xs = [x for x, _ in coords]
    ys = [y for _, y in coords]
    return min(xs), min(ys), max(xs), max(ys)


def bars(font, horizontal, vertical):
    """The five bars as (x0, y0, x1, y1) rectangles, at this font's weight."""
    left, h0, right, h1 = bounds(font, horizontal)
    v0, bottom, v1, top = bounds(font, vertical)
    return {
        'h': (left, h0, right, h1),
        'left': (left, h0, v1, h1),
        'v': (v0, bottom, v1, top),
        'down': (v0, bottom, v1, h1),
        'up': (v0, h0, v1, top),
    }


def corners(rect):
    """Geist's own order: clockwise from the top left."""
    x0, y0, x1, y1 = rect
    return [(x0, y1), (x1, y1), (x1, y0), (x0, y0)]


def pointer(font, triangle, horizontal, direction):
    """The pointer's three corners, clockwise."""
    x0, _, x1, _ = bounds(font, triangle)
    _, h0, _, h1 = bounds(font, horizontal)
    middle = (h0 + h1) / 2
    half = round((x1 - x0) / 3)
    if direction == 'right':
        return [(x0, middle + half), (x1, middle), (x0, middle - half)]
    return [(x1, middle - half), (x0, middle), (x1, middle + half)]


def add(font, codepoint, glyph, variations):
    name = f'uni{codepoint:04X}'
    glyph.recalcBounds(font['glyf'])
    font.setGlyphOrder([*font.getGlyphOrder(), name])
    font['glyf'][name] = glyph
    font['hmtx'][name] = (600, glyph.xMin)
    font['gvar'].variations[name] = variations
    for table in font['cmap'].tables:
        if table.isUnicode():
            table.cmap[codepoint] = name


def load(path):
    # Keep the source's timestamp, so a rerun on the same inputs writes the
    # same bytes and the hashed URL only moves when a glyph does.
    return TTFont(path, recalcTimestamp=False)


def save(font, name):
    target = FONTS / f'{name}.woff2'
    font.flavor = 'woff2'
    font.save(target)
    print(f'{target.name}: {target.stat().st_size} bytes')


def substitutes(font, ligatures):
    """The glyphs GSUB reaches: those ligatures, and the tabular figures."""
    gsub = font['GSUB'].table
    chars = {glyph: chr(code) for code, glyph in font.getBestCmap().items()}
    found, glyphs = set(), []
    for record in gsub.FeatureList.FeatureRecord:
        for index in record.Feature.LookupListIndex:
            for table in gsub.LookupList.Lookup[index].SubTable:
                if record.FeatureTag == 'tnum':
                    glyphs += table.mapping.values()
                elif record.FeatureTag == 'liga':
                    for first, entries in table.ligatures.items():
                        for entry in entries:
                            parts = [first, *entry.Component]
                            text = ''.join(chars[part] for part in parts)
                            if text in ligatures:
                                found.add(text)
                                glyphs.append(entry.LigGlyph)
    assert found == set(ligatures), f'no ligature for {set(ligatures) - found}'
    return glyphs


def cut(font, codepoints, ligatures=()):
    options = subset.Options()
    # Only the substitutions named above. `locl` and `ccmp` serve Turkish and
    # Catalan text and combining marks, none of which are in these files.
    options.layout_closure = False
    options.layout_features = ['kern', 'liga', 'tnum'] if ligatures else []
    options.name_IDs = [1, 2]
    options.notdef_outline = True
    # STAT names styles for font menus, and this avar maps each value to itself.
    options.drop_tables += ['STAT', 'avar']
    assert all(k == v for k, v in font['avar'].segments['wght'].items())
    subsetter = subset.Subsetter(options)
    subsetter.populate(
        unicodes=codepoints,
        glyphs=substitutes(font, ligatures) if ligatures else [],
    )
    subsetter.subset(font)
    font['fvar'].instances = []


def symbols():
    font = load(MONO)
    gvar = font['gvar']
    axis = font['fvar'].axes[0]
    assert axis.axisTag == 'wght'
    cmap = font.getBestCmap()
    horizontal, vertical = cmap[0x2500], cmap[0x2502]  # ─ │

    # ─ carries one variation, peaking at the heaviest weight. The drawn
    # glyphs reuse its region, so they interpolate exactly as ─ and │ do.
    reference = gvar.variations[horizontal]
    assert len(reference) == 1, 'expected a single wght variation on ─'
    region = reference[0].axes

    assert font['hmtx'][horizontal][0] == 600, 'expected a 600-unit cell'

    light = bars(font, horizontal, vertical)
    heaviest = instantiateVariableFont(font, {'wght': axis.maxValue})
    heavy = bars(heaviest, horizontal, vertical)

    for codepoint, recipe in GLYPHS.items():
        pen = TTGlyphPen(None)
        start, end = [], []
        for bar in recipe:
            first, *rest = corners(light[bar])
            pen.moveTo(first)
            for point in rest:
                pen.lineTo(point)
            pen.closePath()
            start += corners(light[bar])
            end += corners(heavy[bar])
        # Four phantom points close the delta list; the advance never varies.
        deltas = [(x1 - x0, y1 - y0) for (x0, y0), (x1, y1) in zip(start, end)]
        variation = TupleVariation(region, deltas + [(0, 0)] * 4)
        add(font, codepoint, pen.glyph(), [variation])

    triangle = cmap[0x25B2]  # ▲
    assert not gvar.variations.get(triangle), 'expected ▲ not to vary'
    for codepoint, direction in POINTERS.items():
        first, *rest = pointer(font, triangle, horizontal, direction)
        pen = TTGlyphPen(None)
        pen.moveTo(first)
        for point in rest:
            pen.lineTo(point)
        pen.closePath()
        add(font, codepoint, pen.glyph(), [])

    codepoints = sorted([*GLYPHS, *POINTERS, *SYMBOLS])
    cut(font, codepoints)
    save(font, 'GeistMono-symbols')
    return codepoints


def main():
    for weight in SANS_WEIGHTS:
        font = load(SANS)
        cut(font, font.getBestCmap(), LIGATURES[SANS])
        # A static font has no overlap flags to tell CoreText that two contours
        # cross, so the crossings are merged instead.
        font = instantiateVariableFont(
            font, {'wght': weight}, overlap=OverlapMode.REMOVE
        )
        save(font, f'GeistSans-{weight}')

    font = load(MONO)
    cut(font, set(font.getBestCmap()) - set(SYMBOLS), LIGATURES[MONO])
    save(font, 'GeistMono-core')

    # The same 8-hex sha256 prefix fonts.ts hashes files with.
    sidecar = {
        'symbols': symbols(),
        'from': {
            path.stem: hashlib.sha256(path.read_bytes()).hexdigest()[:8]
            for path in (SANS, MONO)
        },
    }
    (FONTS / 'cut.json').write_text(json.dumps(sidecar, indent=2) + '\n')


if __name__ == '__main__':
    main()
