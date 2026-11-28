"""Draws the map in the Visit section from real OpenStreetMap data, in Morrow's colours.

Source (never edited): media/source/map-osm.json, the streets, buildings, gardens and stations of
a patch of Marylebone, London W1, around Bond Street station, as downloaded from the Overpass API
(see fetch() below). Output: public/media/map/map.svg, which the site loads into the page.

Morrow is fictional, so its street is too: Hinde Street is labelled "Larkspur Row", and the café's
pin sits on its corner. The walking route from Bond Street station is found along the real streets.

Map data © OpenStreetMap contributors (ODbL), credited on the map itself.
"""

import heapq
import json
import math
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "media" / "source" / "map-osm.json"

# The area, as south, west, north and east edges in degrees.
SOUTH, WEST, NORTH, EAST = 51.5132, -0.1562, 51.5192, -0.1451
WIDTH = 1200  # map units across; the height follows from the area's shape

CAFE_STREET = "Hinde Street"        # shown as...
CAFE_NAME = "Larkspur Row"
CAFE_CORNER = "Mandeville Place"    # the pin sits where the café street meets this one
STATION = "Bond Street"

# Street width in metres by kind of street, as drawn.
ROADS = {
    "primary": 13, "secondary": 11, "tertiary": 10, "tertiary_link": 8,
    "residential": 7.5, "unclassified": 7.5, "living_street": 7, "pedestrian": 7, "service": 4.5,
}
# The order streets are labelled in, most important first.
RANK = ["primary", "secondary", "tertiary", "residential", "unclassified", "pedestrian"]
MAX_LABELS = 13

LAT0 = (SOUTH + NORTH) / 2
KX = math.cos(math.radians(LAT0)) * 111320  # metres per degree of longitude here
KY = 110540                                  # metres per degree of latitude
SCALE = WIDTH / ((EAST - WEST) * KX)          # map units per metre
HEIGHT = round((NORTH - SOUTH) * KY * SCALE)


def fetch():
    """Downloads the source data again (only needed to change the area)."""
    box = f"{SOUTH},{WEST},{NORTH},{EAST}"
    query = (
        f'[out:json][timeout:150];(way["highway"]({box});way["building"]({box});relation["building"]({box});'
        f'way["leisure"~"park|garden"]({box});way["landuse"~"grass|recreation_ground"]({box});'
        f'node["railway"="station"]({box});node["public_transport"="station"]({box}););out geom;'
    )
    subprocess.run(["curl", "-s", "--max-time", "180", "-A", "morrow-map-build", "-o", str(SOURCE),
                    "https://maps.mail.ru/osm/tools/overpass/api/interpreter", "--data-urlencode", f"data={query}"],
                   check=True)


def project(point):
    return ((point["lon"] - WEST) * KX * SCALE, (NORTH - point["lat"]) * KY * SCALE)


def simplify(points, tolerance):
    """Ramer-Douglas-Peucker: drops points that change the line by less than `tolerance`."""
    if len(points) < 3:
        return points
    (ax, ay), (bx, by) = points[0], points[-1]
    length = math.hypot(bx - ax, by - ay) or 1e-9
    worst, index = 0.0, 0
    for i, (px, py) in enumerate(points[1:-1], 1):
        distance = abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / length
        if distance > worst:
            worst, index = distance, i
    if worst <= tolerance:
        return [points[0], points[-1]]
    return simplify(points[: index + 1], tolerance)[:-1] + simplify(points[index:], tolerance)


def simplify_ring(points, tolerance):
    """The same for a closed outline (which starts and ends on the same point): split it in two at
    the point farthest from the start, and simplify each half."""
    if len(points) < 4:
        return points
    far = max(range(len(points)), key=lambda i: math.dist(points[0], points[i]))
    return simplify(points[: far + 1], tolerance)[:-1] + simplify(points[far:], tolerance)


def path(points, closed=False):
    d = "M" + "L".join(f"{x:.1f} {y:.1f}" for x, y in points)
    return d + "Z" if closed else d


def length(points):
    return sum(math.dist(a, b) for a, b in zip(points, points[1:]))


def chains(segments):
    """Joins a street's separate pieces end to end into the longest lines they make."""
    pieces = [list(s) for s in segments]
    joined = True
    while joined:
        joined = False
        for i in range(len(pieces)):
            for j in range(len(pieces)):
                if i == j:
                    continue
                a, b = pieces[i], pieces[j]
                if math.dist(a[-1], b[0]) < 0.5:
                    pieces[i] = a + b[1:]
                elif math.dist(a[-1], b[-1]) < 0.5:
                    pieces[i] = a + b[::-1][1:]
                else:
                    continue
                del pieces[j]
                joined = True
                break
            if joined:
                break
    return pieces


def shortest_route(ways, start, goal):
    """Dijkstra over the street network, between two OpenStreetMap node ids."""
    graph = {}
    for way in ways:
        ids, pts = way["nodes"], [project(p) for p in way["geometry"]]
        for (a, pa), (b, pb) in zip(zip(ids, pts), zip(ids[1:], pts[1:])):
            cost = math.dist(pa, pb)
            graph.setdefault(a, []).append((b, cost, pb))
            graph.setdefault(b, []).append((a, cost, pa))
    best, previous, queue = {start: 0.0}, {}, [(0.0, start)]
    while queue:
        cost, node = heapq.heappop(queue)
        if node == goal:
            break
        if cost > best.get(node, math.inf):
            continue
        for neighbour, step, _ in graph.get(node, []):
            total = cost + step
            if total < best.get(neighbour, math.inf):
                best[neighbour], previous[neighbour] = total, node
                heapq.heappush(queue, (total, neighbour))
    route, node = [goal], goal
    while node != start:
        node = previous[node]
        route.append(node)
    return route[::-1]


def label_path(points):
    """A label's baseline, running left to right (or upwards, if the street is nearly upright)."""
    line = simplify(points, 6)
    (x0, y0), (x1, y1) = line[0], line[-1]
    upright = abs(x1 - x0) < abs(y1 - y0) * 0.35
    if (upright and y1 > y0) or (not upright and x1 < x0):
        line = line[::-1]
    return line


def extend(line, need, corner):
    """Fits a name on a short street that meets the café's corner: the line is cut back from the
    corner, to keep the name clear of the pin, then lengthened straight out from its other end."""
    if math.dist(line[-1], corner) < math.dist(line[0], corner):
        line = line[::-1]  # the corner end first
    (ax, ay), (bx, by) = line[0], line[1]
    d = math.dist(line[0], line[1]) or 1
    clear = min(58, d * 0.8)
    line = [(ax + (bx - ax) / d * clear, ay + (by - ay) / d * clear), *line[1:]]
    extra = need - length(line)
    if extra > 0:
        (cx, cy), (dx, dy) = line[-2], line[-1]
        d = math.dist(line[-2], line[-1]) or 1
        line = [*line, (dx + (dx - cx) / d * extra, dy + (dy - cy) / d * extra)]
    return line


def along(line, at, span, step=8):
    """Points every `step` along the stretch of `line` of length `span` centred at fraction `at`."""
    total = length(line)
    middle = total * at
    if middle - span / 2 < 0 or middle + span / 2 > total:
        return None
    points, run = [], 0.0
    for a, b in zip(line, line[1:]):
        seg = math.dist(a, b)
        d = math.ceil((max(run, middle - span / 2) - run) / step) * step
        while run + d <= min(run + seg, middle + span / 2):
            t = d / seg if seg else 0
            points.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
            d += step
        run += seg
    return points


def bends(points, limit=18):
    """Whether a run of points turns more than `limit` degrees anywhere (letters would crowd there)."""
    headings = [math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) for a, b in zip(points, points[1:]) if math.dist(a, b) > 1]
    turns = [abs((h1 - h0 + 180) % 360 - 180) for h0, h1 in zip(headings, headings[2:])]
    return any(t > limit for t in turns)


def centroid(ring):
    area = cx = cy = 0.0
    for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]):
        cross = x0 * y1 - x1 * y0
        area += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    return cx / (3 * area), cy / (3 * area)


def build(out_dir):
    if not SOURCE.exists():
        fetch()
    elements = json.loads(SOURCE.read_text(encoding="utf-8"))["elements"]
    out_dir.mkdir(parents=True, exist_ok=True)
    nodes = {}  # every street node's position, by id
    streets, buildings, greens, stations = [], [], [], []
    for e in elements:
        tags = e.get("tags", {})
        if e["type"] == "node":
            if tags.get("name") == STATION:
                stations.append(project(e))
            continue
        if e["type"] == "way" and tags.get("highway") in ROADS:
            streets.append(e)
            for node_id, point in zip(e["nodes"], e["geometry"]):
                nodes[node_id] = project(point)
        elif "building" in tags:
            rings = [e["geometry"]] if e["type"] == "way" else [m["geometry"] for m in e.get("members", []) if m.get("role") == "outer" and "geometry" in m]
            for ring in rings:
                buildings.append(simplify_ring([project(p) for p in ring], 0.6))
        elif e["type"] == "way" and (tags.get("leisure") in ("park", "garden") or tags.get("landuse") in ("grass", "recreation_ground")):
            greens.append((tags.get("name"), [project(p) for p in e["geometry"]]))

    # The café: on the corner where its street meets the cross street.
    cafe_ids = {n for w in streets if w["tags"].get("name") == CAFE_STREET for n in w["nodes"]}
    corner_ids = {n for w in streets if w["tags"].get("name") == CAFE_CORNER for n in w["nodes"]}
    corner = next(iter(cafe_ids & corner_ids))
    cafe = nodes[corner]

    # The walk from the station: from the street node nearest its entrance, along the streets.
    entrance = min(stations, key=lambda p: p[1])  # the entrance on Oxford Street, the northern one
    start = min(nodes, key=lambda n: math.dist(nodes[n], entrance))
    route_ids = shortest_route(streets, start, corner)
    route = [nodes[n] for n in route_ids]
    walk_points = along(route, 0.5, length(route))
    walk_metres = length(route) / SCALE

    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {WIDTH} {HEIGHT}" class="map" role="img" '
           f'aria-label="Map: Morrow on Larkspur Row, a {round(walk_metres / 80)}-minute walk from Bond Street station">']
    svg.append(f'<g><rect class="map__land" width="{WIDTH}" height="{HEIGHT}"/>')
    svg.append('<path class="map__green" d="' + "".join(path(simplify_ring(g, 0.8), True) for _, g in greens) + '"/>')
    svg.append('<path class="map__buildings" d="' + "".join(path(b, True) for b in buildings if len(b) > 2) + '"/>')
    for kind in ["service", "pedestrian", "living_street", "unclassified", "residential", "tertiary_link", "tertiary", "secondary", "primary"]:
        ways = [simplify([project(p) for p in w["geometry"]], 0.5) for w in streets if w["tags"]["highway"] == kind]
        if ways:
            width = ROADS[kind] * SCALE
            svg.append(f'<path class="map__road map__road--{kind}" stroke-width="{width:.1f}" d="' + "".join(path(w) for w in ways) + '"/>')
    svg.append("</g>")

    # Street names, most important first, skipping any that would crowd another or the edges.
    named = {}
    for w in streets:
        name = w["tags"].get("name")
        if name:
            named.setdefault(name, {"kind": w["tags"]["highway"], "pieces": []})
            named[name]["pieces"].append([project(p) for p in w["geometry"]])
            if RANK.index(w["tags"]["highway"]) < RANK.index(named[name]["kind"]) if w["tags"]["highway"] in RANK and named[name]["kind"] in RANK else False:
                named[name]["kind"] = w["tags"]["highway"]
    order = sorted(named, key=lambda n: (n != CAFE_STREET, RANK.index(named[n]["kind"]) if named[n]["kind"] in RANK else 9,
                                         -max(length(c) for c in chains(named[n]["pieces"]))))
    placed, labels = [], []
    for name in order:
        if len(labels) >= MAX_LABELS:
            break
        text = (CAFE_NAME if name == CAFE_STREET else name).upper()
        size = 17 if name == CAFE_STREET else 15
        need = len(text) * size * 0.9 + 40  # spaced capitals: about 0.9 of the size each
        line = max(chains(named[name]["pieces"]), key=length)
        if name == CAFE_STREET:
            line = extend(line, need, cafe)  # a short street, but its name must show
        if length(line) < need or any(g and g.startswith(name) for g, _ in greens):
            continue  # too short to name, or a square whose garden is named instead
        line = label_path(line)
        # Try the middle of the street first, then other places along it, and take the first spot
        # clear of the other names, the gold walk, the pin, the station and the map's edges.
        for at in (0.5, 0.35, 0.65, 0.22, 0.78):
            samples = along(line, at, need - 40)
            if samples is None or bends(samples):
                continue
            if any(not (60 < x < WIDTH - 60 and 60 < y < HEIGHT - 60) for x, y in samples):
                continue
            if any(math.dist(q, r) < 34 for q in samples for r in placed):
                continue
            if name != CAFE_STREET and (any(math.dist(q, r) < 24 for q in samples for r in walk_points)
                                        or any(math.dist(q, r) < 70 for q in samples for r in (cafe, entrance))):
                continue
            placed.extend(samples)
            labels.append((name, text, size, line, at))
            break

    svg.append("<defs>" + "".join(f'<path id="map-street-{i}" d="{path(line)}"/>' for i, (_, _, _, line, _) in enumerate(labels)) + "</defs>")
    for i, (name, text, size, _, at) in enumerate(labels):
        css = "map__street map__street--cafe" if name == CAFE_STREET else "map__street"
        svg.append(f'<text class="{css}" font-size="{size}" dy="{size * 0.35:.1f}"><textPath href="#map-street-{i}" '
                   f'startOffset="{at * 100:.0f}%" text-anchor="middle">{text}</textPath></text>')
    for name, green in greens:
        if not name or not (0 < green[0][0] < WIDTH and 0 < green[0][1] < HEIGHT):
            continue
        place = name.replace(" Garden", "").replace(" South", "")
        cx, cy = centroid(green[:-1])
        span = len(place) * 20 * 0.42
        box = [(cx + dx, cy) for dx in range(int(-span / 2), int(span / 2) + 1, 8)]
        if any(math.dist(b, q) < 30 for b in box for q in placed) or any(math.dist(b, cafe) < 80 for b in box):
            continue
        svg.append(f'<text class="map__place" x="{cx:.0f}" y="{cy + 6:.0f}" text-anchor="middle">{place}</text>')

    svg.append(f'<text class="map__credit" x="{WIDTH - 24}" y="{HEIGHT - 20}" text-anchor="end">© OpenStreetMap contributors</text>')
    svg.append("</svg>")

    # The walk, the station it starts from, and the café, on a light layer of their own: the pin
    # pulses for as long as it is on screen, and redrawing this layer is cheap where redrawing the
    # whole map, every frame, would not be.
    top = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {WIDTH} {HEIGHT}" class="map map--route" aria-hidden="true">']
    top.append(f'<path class="map__route map__route--glow" d="{path(route)}"/><path class="map__route" d="{path(route)}"/>')
    sx, sy = route[0]
    top.append(f'<g class="map__station" transform="translate({sx:.1f} {sy:.1f})"><circle r="11"/><circle r="4.5" class="map__station-dot"/>'
               f'<text x="20" y="6">Bond Street station</text></g>')
    top.append(f'<g class="map__pin" transform="translate({cafe[0]:.1f} {cafe[1]:.1f})"><circle r="46" class="map__pulse"/>'
               f'<circle r="16" class="map__pin-ring"/><circle r="8"/><text class="map__label" x="26" y="-20">Morrow</text></g>')
    top.append("</svg>")

    (out_dir / "map.svg").write_text("".join(svg), encoding="utf-8")
    (out_dir / "map-route.svg").write_text("".join(top), encoding="utf-8")
    size = sum((out_dir / f).stat().st_size for f in ("map.svg", "map-route.svg")) / 1000
    print(f"  map: {len(buildings)} buildings, {len(streets)} streets, {len(labels)} names, walk {walk_metres:.0f} m; {size:.0f} KB")


if __name__ == "__main__":
    build(ROOT / "public" / "media" / "map")
